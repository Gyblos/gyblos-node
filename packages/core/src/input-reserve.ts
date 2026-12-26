import { requiresLongInput } from '@gyblos/protocol/batch-channel';
import {
  conversationBytes,
  countedTools,
} from '@gyblos/protocol/request-options';
import { inTurns } from '@gyblos/runtime/turns';

import { DECLARED_ESTIMATE, INPUT_RESERVE } from './constants';
import { textTokenSteps, type textTokenBounds } from './text-tokens';

type Conversation = Parameters<typeof conversationBytes>[0];
type Bounds = ReturnType<typeof textTokenBounds>;

function* textsOf(input: Conversation) {
  for (const message of input.messages) {
    yield [message.content, 'toolCallId' in message ? message.toolCallId : ''];
    const calls = 'toolCalls' in message ? message.toolCalls : [];
    for (const call of calls) yield [call.id, call.name, call.arguments];
  }
  for (const tool of countedTools(input) ?? [])
    yield [tool.name, tool.description ?? '', tool.parameters];
}

const typicalTokens = (input: Conversation) =>
  Math.ceil(conversationBytes(input) / DECLARED_ESTIMATE.bytesPerToken);

const mostTokens = (input: Conversation) =>
  conversationBytes(input) +
  DECLARED_ESTIMATE.templateTokens * input.messages.length;

const textKey = async (text: string) =>
  Buffer.from(
    await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(JSON.stringify([text.length, text])),
    ),
  ).toString('base64');

function keepNewest<Value>(
  kept: Map<string, Value>,
  key: string,
  value: Value,
  most: number,
) {
  kept.delete(key);
  kept.set(key, value);
  for (const [oldest] of kept) {
    if (kept.size <= most) return;
    kept.delete(oldest);
  }
}

async function keysOf(input: Conversation) {
  const texts = [...textsOf(input)]
    .flat()
    .filter((text) => text.length >= INPUT_RESERVE.rememberedLetters);
  return new Map(
    await Promise.all(
      texts.map(async (text) => [text, await textKey(text)] as const),
    ),
  );
}

export function inputReserve(count = textTokenSteps) {
  const readers = new Map<string, Map<string, Bounds>>();

  function* countedTokens(
    input: Conversation,
    bound: keyof Bounds,
    keys: ReadonlyMap<string, string>,
    known: Map<string, Bounds>,
  ) {
    let tokens = 0;
    for (const texts of textsOf(input)) {
      tokens += INPUT_RESERVE.messageTokens;
      for (const text of texts) {
        const key = keys.get(text);
        const bounds =
          (key === undefined ? undefined : known.get(key)) ??
          (yield* count(text));
        if (key !== undefined)
          keepNewest(known, key, bounds, INPUT_RESERVE.rememberedTexts);
        tokens += bounds[bound];
      }
    }
    return tokens;
  }

  async function counted(
    input: Conversation,
    bound: keyof Bounds,
    reader: string,
  ) {
    const keys = await keysOf(input);
    const known = readers.get(reader) ?? new Map<string, Bounds>();
    keepNewest(readers, reader, known, INPUT_RESERVE.rememberedReaders);
    return inTurns(countedTokens(input, bound, keys, known));
  }

  async function reserved(input: Conversation, reader = '') {
    return Math.min(
      mostTokens(input),
      INPUT_RESERVE.conversationTokens +
        Math.max(typicalTokens(input), await counted(input, 'ceiling', reader)),
    );
  }

  async function leastPaid(input: Conversation, reader = '') {
    if (requiresLongInput(input)) return reserved(input, reader);
    const credible = await counted(input, 'credible', reader);
    return Math.min(
      mostTokens(input),
      Math.max(
        typicalTokens(input),
        Math.ceil(credible * INPUT_RESERVE.shortQuestionShare),
      ),
    );
  }
  return { reserved, leastPaid };
}

const remembered = inputReserve();
export const reservedInputTokens = remembered.reserved;
export const leastPaidInputTokens = remembered.leastPaid;
