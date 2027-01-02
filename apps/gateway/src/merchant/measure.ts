import { serverSentData } from '@gyblos/core/engine-http';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { AGENT_CHAT } from '@gyblos/protocol/constants';

import {
  COMPLETION_PREFIX,
  ERRORS,
  JSON_TYPE,
  LIMITS,
  SSE,
  STATUS,
} from '../constants';
import { limitedText, parseJson, record } from '../contract';
import { channelCost } from '../managed-pricing';
import type { Delivery } from './delivery';
import { EngineCompletion } from './engine-response';
import { engineRefused } from './engine-stream';
import type { JournalResult } from './journal';
import type { MerchantOffer, Purchase } from './purchase';
import { contentType } from './transport-constants';

type Frame = ReturnType<EngineCompletion['frame']>;
export type Terminal = Frame & ReturnType<EngineCompletion['confirmed']>;
export type Measurement = { result: JournalResult; terminal?: Terminal };

function checkId(value: unknown, purchase: Purchase) {
  if (
    !record(value) ||
    value.id !== COMPLETION_PREFIX + purchase.requestId ||
    value.model !== purchase.chat.model
  )
    throw Error(ERRORS.UPSTREAM);
  return value;
}
async function readStream(
  body: ReadableStream<Uint8Array>,
  answer: EngineCompletion,
  purchase: Purchase,
  delivery: Delivery,
  fromSeller: boolean,
) {
  const events = serverSentData(body, {
    eventCharacters: LIMITS.fragment,
    streamCharacters: LIMITS.answer,
  });
  let terminal: Frame | undefined;
  let first = !fromSeller;
  for await (const raw of events) {
    const data = raw.trim();
    if (data === AGENT_CHAT.STREAM_DONE) {
      if (!terminal) throw Error(ERRORS.UPSTREAM);
      return { ...terminal, ...answer.confirmed() };
    }
    const value = parseJson(data);
    if (first && engineRefused(value)) return;
    first = false;
    const next = answer.frame(checkId(value, purchase));
    if (!next.choices.length) continue;
    if (next.choices[0]?.finish_reason) terminal = next;
    else delivery.frame(next);
  }
  throw Error(ERRORS.UPSTREAM);
}
async function measured(
  response: Response,
  purchase: Purchase,
  delivery: Delivery,
  fromSeller: boolean,
) {
  const { requestId, chat } = purchase;
  const answer = new EngineCompletion(requestId, chat, chat.model);
  if (
    !response.body ||
    contentType(response.headers.get('content-type')) !==
      (chat.stream ? SSE : JSON_TYPE)
  ) {
    await response.body?.cancel().catch(() => {});
    throw Error(ERRORS.UPSTREAM);
  }
  if (chat.stream)
    return readStream(response.body, answer, purchase, delivery, fromSeller);
  const raw = parseJson(await limitedText(response, LIMITS.answer));
  const frame = answer.frame(checkId(raw, purchase));
  return { ...frame, ...answer.confirmed() };
}
function limited(terminal: Terminal, { maxInputTokens }: MerchantOffer) {
  const { usage } = terminal;
  if (usage.prompt_tokens <= maxInputTokens) return terminal;
  const cached = usage.prompt_tokens_details?.cached_tokens;
  return {
    ...terminal,
    usage: {
      prompt_tokens: maxInputTokens,
      ...(cached !== undefined && {
        prompt_tokens_details: {
          cached_tokens: Math.min(cached, maxInputTokens),
        },
      }),
      completion_tokens: usage.completion_tokens,
      total_tokens: maxInputTokens + usage.completion_tokens,
    },
  };
}
function unsent(requestId: string): Measurement {
  const result = { requestId, input: 0, output: 0, chargedAtomic: '0' };
  return { result: { ...result, unsent: true } };
}
export async function measure(
  response: Response,
  purchase: Purchase,
  offer: MerchantOffer,
  delivery: Delivery,
  fromSeller: boolean,
): Promise<Measurement> {
  const { requestId } = purchase;
  if (response.status !== STATUS.OK) {
    const raw = parseJson(await limitedText(response, LIMITS.console));
    if (
      !record(raw) ||
      !record(raw.error) ||
      raw.error[BUYER_API.NEVER_SENT_FIELD] !== true ||
      (fromSeller &&
        (raw.lineId !== requestId || response.status !== STATUS.UNPROCESSABLE))
    )
      throw Error(ERRORS.UPSTREAM);
    return unsent(requestId);
  }
  const answer = await measured(response, purchase, delivery, fromSeller);
  if (!answer) return unsent(requestId);
  const terminal = fromSeller ? answer : limited(answer, offer);
  const { prompt_tokens: input, completion_tokens: output } = terminal.usage;
  const finishReason = terminal.choices[0]?.finish_reason;
  if (!finishReason) throw Error(ERRORS.REVIEW);
  const chargedAtomic = String(channelCost(offer, { input, output }));
  if (BigInt(chargedAtomic) > BigInt(purchase.maxAtomic))
    throw Error(ERRORS.REVIEW);
  return {
    terminal,
    result: {
      requestId,
      input,
      cachedInputTokens: terminal.usage.prompt_tokens_details?.cached_tokens,
      output,
      chargedAtomic,
      model: terminal.model,
      finishReason,
      unsent: false,
    },
  };
}
