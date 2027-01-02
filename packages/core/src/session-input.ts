// Recounts the entire quote-bound conversation before any session reservation or financial construction;
// a declared offer, which has no public tokenizer, is estimated from its bytes instead.
import {
  BATCH_CHANNEL,
  BatchChannelError,
  batchExecutionInput,
  batchFail,
} from '@gyblos/protocol/batch-channel';
import {
  CONTROL_METERING_MODES,
  REASONING_LEVELS,
  V2_PRICING,
  type ControlMeteringMode,
} from '@gyblos/protocol/constants';
import type {
  InferenceOfferV2,
  SignedOfferV2,
} from '@gyblos/protocol/control-types';
import type { ChatTokenizer } from '@gyblos/protocol/engine';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import {
  inferenceAllowsToolCalls,
  inferenceNeedsTools,
} from '@gyblos/protocol/inference';
import { usesPinnedTokenizer } from '@gyblos/protocol/models';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { conversationBytes } from '@gyblos/protocol/request-options';

import { DECLARED_ESTIMATE, RECOUNT_BYTES_PER_TOKEN } from './constants';
import { leastPaidInputTokens, reservedInputTokens } from './input-reserve';
import { chargeV2 } from './pricing-v2';

export const matchesPinnedTokenizerMetering = (
  mode: ControlMeteringMode,
  modelId: string,
) =>
  (mode === CONTROL_METERING_MODES.RECOUNTED) === usesPinnedTokenizer(modelId);

export const metersAsItsModel = (offer: InferenceOfferV2) =>
  matchesPinnedTokenizerMetering(offer.meteringMode, offer.selection.modelId);

type Conversation = Pick<
  FreeExecutionBuildInput,
  'messages' | 'tools' | 'options'
>;

// A declared offer's prompt, before execution: its bytes at a typical bytes-per-token ratio.
function declaredEstimate(input: Conversation) {
  return Math.ceil(conversationBytes(input) / DECLARED_ESTIMATE.bytesPerToken);
}

type AnswerOffer = Pick<
  SignedOfferV2['offer'],
  'maxTokens' | 'maxAtomic' | 'model' | 'prices'
>;

function affordableTokens(offer: AnswerOffer, inputTokens: number) {
  const output = BigInt(offer.prices.outputAtomicPerMtok);
  if (output === 0n) return offer.maxTokens;
  const input = BigInt(offer.prices.inputAtomicPerMtok) * BigInt(inputTokens);
  const budget =
    BigInt(offer.maxAtomic) * BigInt(V2_PRICING.tokensPerUnit) - input;
  return budget > 0n ? Number(budget / output) : 0;
}

export async function fittedSessionAnswer(
  offer: AnswerOffer,
  input: Conversation & { maxTokens: number },
  recounted?: number,
) {
  const inputTokens = recounted ?? declaredEstimate(input);
  const dense =
    recounted ??
    Math.ceil(conversationBytes(input) / DECLARED_ESTIMATE.denseBytesPerToken);
  const asked = Math.min(input.maxTokens, offer.maxTokens);
  const standard = Math.min(asked, BATCH_CHANNEL.standardOutputTokens);
  const context = offer.model.contextTokens;
  const long = Math.min(
    asked,
    context - dense,
    affordableTokens(offer, recounted ?? (await reservedInputTokens(input))),
  );
  if (long >= standard) return long;
  const room = Math.min(standard, context - inputTokens);
  return room >= Math.min(standard, DECLARED_ESTIMATE.minimumAnswer)
    ? room
    : standard;
}

export class SessionContextOverflow extends BatchChannelError {
  constructor() {
    super(PAID_EXECUTION_CODES.LIMIT);
  }
}

export class ShortenedAnswer extends SessionContextOverflow {}

export async function recountSessionInput(
  quote: SignedOfferV2,
  data: FreeExecutionBuildInput,
  meter: Pick<ChatTokenizer, 'chat' | 'output'> & {
    supportsToolCalls?: boolean;
  },
  reader?: string,
) {
  const input = batchExecutionInput(quote, data);
  const mode = quote.offer.meteringMode;
  if (
    !metersAsItsModel(quote.offer) ||
    (quote.offer.blockWindow !== undefined &&
      inferenceAllowsToolCalls(input)) ||
    (quote.offer.reasoning !== REASONING_LEVELS.OFF &&
      mode !== CONTROL_METERING_MODES.DECLARED) ||
    (mode !== CONTROL_METERING_MODES.RECOUNTED &&
      mode !== CONTROL_METERING_MODES.DECLARED)
  )
    return batchFail(PAID_EXECUTION_CODES.UNSUPPORTED);
  let inputTokens: number;
  let paidTokens: number | undefined;
  try {
    if (mode === CONTROL_METERING_MODES.DECLARED) {
      inputTokens = declaredEstimate(input);
      paidTokens = await leastPaidInputTokens(input, reader);
    } else {
      if (
        inferenceNeedsTools(input) &&
        !meter.output &&
        !meter.supportsToolCalls
      )
        return batchFail(PAID_EXECUTION_CODES.UNSUPPORTED);
      if (
        conversationBytes({
          messages: input.messages,
          ...(inferenceAllowsToolCalls(input) && { tools: input.tools }),
        }) >
        quote.offer.model.contextTokens * RECOUNT_BYTES_PER_TOKEN
      )
        throw new SessionContextOverflow();
      inputTokens = meter.chat(input.messages, input.tools, input.toolChoice);
    }
  } catch (error) {
    if (error instanceof SessionContextOverflow) throw error;
    return batchFail(PAID_EXECUTION_CODES.UNSUPPORTED);
  }
  if (!Number.isSafeInteger(inputTokens) || inputTokens < 0)
    return batchFail(PAID_EXECUTION_CODES.LIMIT);
  if (inputTokens + input.maxTokens > quote.offer.model.contextTokens)
    throw new SessionContextOverflow();
  if (
    chargeV2(
      { input: paidTokens ?? inputTokens, output: input.maxTokens },
      quote.offer.prices,
    ) > BigInt(quote.offer.maxAtomic)
  )
    return batchFail(PAID_EXECUTION_CODES.BUDGET_EXHAUSTED);
  return { input, inputTokens };
}
