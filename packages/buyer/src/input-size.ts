// The buyer's estimate of a request's input tokens, sent in quotes so a seller too slow to read it in
// time can refuse before the prompt is sent. The buyer holds no tokenizer for a free offer: about four
// bytes per token over the conversation and the tools offered. Every seller asked receives it, so it is
// rounded up to whole steps: an exact size next to a stable node id would link a conversation's turns.
import { DECLARED_METER } from '@gyblos/node/free-meter';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import {
  CONTROL_METERING_MODES,
  FREE_EXECUTION,
} from '@gyblos/protocol/constants';
import type { InferenceOfferV2 } from '@gyblos/protocol/control-types';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import {
  conversationBytes,
  countedTools,
} from '@gyblos/protocol/request-options';

export const BYTES_PER_TOKEN = 4;
export const INPUT_SIZE_STEP = 1024;

export function estimatedInputTokens(
  input: Pick<FreeExecutionBuildInput, 'messages' | 'tools' | 'options'>,
) {
  const bytes = Buffer.byteLength(
    JSON.stringify([input.messages, countedTools(input) ?? null]),
  );
  const tokens = Math.max(1, Math.ceil(bytes / BYTES_PER_TOKEN));
  return Math.ceil(tokens / INPUT_SIZE_STEP) * INPUT_SIZE_STEP;
}

const FREE_ENVELOPE_BYTES = 8192;
export const tooLongForFree = (
  input: Pick<FreeExecutionBuildInput, 'messages' | 'tools' | 'options'>,
) =>
  conversationBytes(input) > FREE_EXECUTION.inputBytes ||
  Buffer.byteLength(
    JSON.stringify([input.messages, countedTools(input) ?? []]),
  ) >
    FREE_EXECUTION.requestBytes - FREE_ENVELOPE_BYTES;

const CARRIED_BYTES_PER_TOKEN = 5;
type CarriedLimits = { contextTokens: number; paidOnly: boolean };
export const carriedContext = ({ contextTokens, paidOnly }: CarriedLimits) =>
  Math.min(
    contextTokens,
    Math.floor(
      (paidOnly ? BATCH_CHANNEL.inputBytes : FREE_EXECUTION.inputBytes) /
        CARRIED_BYTES_PER_TOKEN,
    ),
  );

export const MIN_FITTED_ANSWER = 256;
export function fittedAnswer(
  input: FreeExecutionBuildInput,
  offer: Pick<InferenceOfferV2, 'maxTokens' | 'meteringMode' | 'model'>,
) {
  if (tooLongForFree(input)) return undefined;
  const used =
    offer.meteringMode === CONTROL_METERING_MODES.DECLARED
      ? DECLARED_METER.chat(input.messages, countedTools(input))
      : Math.ceil(
          Buffer.byteLength(
            JSON.stringify([input.messages, input.tools ?? null]),
          ) / BYTES_PER_TOKEN,
        );
  const room = offer.model.contextTokens - used;
  const asked = Math.min(input.maxTokens, offer.maxTokens);
  return room >= Math.min(asked, MIN_FITTED_ANSWER)
    ? Math.min(room, asked)
    : undefined;
}
