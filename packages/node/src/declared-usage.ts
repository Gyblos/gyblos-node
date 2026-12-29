// A declared paid offer bills the usage its engine's provider reports: no public tokenizer is pinned for the
// model, so the buyer cannot recount it. It can still bound it. No token holds less than one UTF-8 byte, so
// the conversation's bytes (with the template allowance DECLARED_METER gives each message) are the most input
// an honest count can reach, and the delivered text's bytes (with an allowance for the reply and for each tool
// call) the most output; no token holds more than declaredMaxTokenBytes either. The seller bills within the
// same bounds and never past the quote's maxAtomic, so an honest bill is always approved; the buyer refuses
// anything else, and the seller is not paid for it. Pure.
import { cachedInput } from '@gyblos/core/engine-provider';
import { chargeUsageV2 } from '@gyblos/core/pricing-v2';
import { textTokenBounds } from '@gyblos/core/text-tokens';
import { INFERENCE_CODES } from '@gyblos/protocol/constants';
import type { InferenceOfferV2 } from '@gyblos/protocol/control-types';
import {
  InferenceError,
  type InferenceBuildInput,
  type InferenceResult,
  type InferenceUsage,
} from '@gyblos/protocol/inference';
import { countedTools } from '@gyblos/protocol/request-options';
import { checkToolCalls } from '@gyblos/protocol/tools';

import {
  DECLARED_INPUT_SLIGHT_EXCESS,
  DECLARED_INPUT_TEMPLATE,
  FREE_METERING,
  OVERBILLED_KINDS,
  type OverbilledKind,
} from './constants';
import { DECLARED_METER } from './free-meter';

const JSON_ESCAPED = /[<>&'\u0080-\uffff]/g;
const bytes = (text: string) => new TextEncoder().encode(text).length;
const count = (value: number) => Number.isSafeInteger(value) && value >= 0;

type Delivered = Pick<InferenceResult, 'text' | 'toolCalls' | 'reasoning'>;

export const deliveredParts = ({
  reasoning = '',
  text,
  toolCalls = [],
}: Delivered) => [
  reasoning,
  text,
  ...toolCalls.flatMap((call) => [call.name, call.arguments]),
];

function inputCeiling(input: InferenceBuildInput) {
  return DECLARED_METER.chat(input.messages, countedTools(input));
}

function credibleInput(input: InferenceBuildInput) {
  const { messages } = input;
  const tools = countedTools(input) ?? [];
  const template = DECLARED_INPUT_TEMPLATE;
  const calls = messages.flatMap((message) =>
    'toolCalls' in message ? message.toolCalls : [],
  );
  const results = messages.filter((message) => 'toolCallId' in message);
  const json = [
    ...calls.map((call) => call.arguments),
    ...results.map((result) => result.content),
    ...tools.map((tool) => (tool.description ?? '') + tool.parameters),
  ].join('');
  const sentArguments = calls.reduce(
    (sum, call) => sum + Object.keys(JSON.parse(call.arguments)).length,
    0,
  );
  const plain = [
    ...messages.map((message) =>
      'toolCallId' in message ? message.toolCallId : message.content,
    ),
    ...calls.map(({ id, name }) => id + name + name),
    ...tools.map((tool) => tool.name),
  ].join('');
  return (
    textTokenBounds(plain + json).credible +
    template.escapedLetterTokens * (json.match(JSON_ESCAPED)?.length ?? 0) +
    template.conversationTokens +
    template.messageTokens * messages.length +
    template.callTokens * calls.length +
    template.argumentTokens * sentArguments +
    template.toolTokens * tools.length
  );
}

// The most and fewest tokens an honest count of this request and delivery can reach.
function declaredBounds(input: InferenceBuildInput, result: Delivered) {
  const calls = result.toolCalls ?? [];
  const delivered = bytes(deliveredParts(result).join(''));
  return {
    input: inputCeiling(input),
    output: Math.min(
      input.maxTokens,
      delivered + FREE_METERING.declaredTemplateTokens * (1 + calls.length),
    ),
    outputFloor: Math.ceil(delivered / FREE_METERING.declaredMaxTokenBytes),
  };
}

// The seller's bill: the provider's count, held to the bounds the buyer will check.
// None exists when the delivery's byte floor exceeds its ceiling (more output than maxTokens can hold):
// the answer is then an invalid response, never a bill the buyer would refuse.
export function boundDeclaredUsage(
  input: InferenceBuildInput,
  result: Delivered & { usage: InferenceUsage },
): InferenceUsage | undefined {
  const bounds = declaredBounds(input, result);
  if (bounds.outputFloor > bounds.output) return undefined;
  // A count below the delivered text's floor is refused earlier (DECLARED_METER.usage); this only keeps
  // the bill inside both bounds.
  const hidden = undeliveredReasoning(result);
  const outputTokens = Math.min(
    Math.max(bounds.outputFloor, result.usage.outputTokens - hidden),
    bounds.output,
    credibleOutput(result),
  );
  const inputTokens = Math.max(
    1,
    Math.min(result.usage.inputTokens, bounds.input, credibleInput(input)),
  );
  const reads = cachedInput(
    result.usage.cachedInputTokens,
    result.usage.inputTokens,
  );
  return {
    inputTokens,
    outputTokens,
    ...withReads(reads, inputTokens),
    ...(hidden ? {} : reasoningOf(result.usage, outputTokens)),
  };
}

export const withReads = (reads: number | undefined, inputTokens: number) =>
  reads === undefined
    ? {}
    : { cachedInputTokens: Math.min(reads, inputTokens) };

function undeliveredReasoning({
  reasoning,
  usage: { outputTokens, reasoningTokens = 0 },
}: Delivered & { usage: InferenceUsage }) {
  return !reasoning && count(reasoningTokens) && reasoningTokens <= outputTokens
    ? reasoningTokens
    : 0;
}

export const leavesOutUndelivered = (
  result: Delivered & { usage: InferenceUsage },
  billed: InferenceUsage,
) =>
  billed.outputTokens < result.usage.outputTokens &&
  (undeliveredReasoning(result) > 0 ||
    result.usage.outputTokens > credibleOutput(result));

function reasoningOf(usage: InferenceUsage, outputTokens: number) {
  return usage.reasoningTokens !== undefined &&
    count(usage.reasoningTokens) &&
    usage.reasoningTokens <= outputTokens
    ? { reasoningTokens: usage.reasoningTokens }
    : {};
}

// The buyer's check of a declared bill; refuses anything outside the bounds.
export function verifyDeclaredUsage(
  input: InferenceBuildInput,
  result: InferenceResult,
): InferenceUsage {
  try {
    checkToolCalls(input, result.toolCalls);
  } catch {
    throw new InferenceError(INFERENCE_CODES.INVALID);
  }
  const { inputTokens, outputTokens, reasoningTokens, cachedInputTokens } =
    result.usage;
  const bounds = declaredBounds(input, result);
  if (
    !count(inputTokens) ||
    !count(outputTokens) ||
    inputTokens < 1 ||
    inputTokens > bounds.input ||
    (cachedInputTokens !== undefined &&
      cachedInput(cachedInputTokens, inputTokens) === undefined) ||
    outputTokens > bounds.output ||
    outputTokens < bounds.outputFloor ||
    (reasoningTokens !== undefined &&
      (!count(reasoningTokens) || reasoningTokens > outputTokens))
  )
    throw new InferenceError(INFERENCE_CODES.INVALID);
  return {
    inputTokens,
    outputTokens,
    ...(reasoningTokens === undefined ? {} : { reasoningTokens }),
    ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
  };
}

// What a declared request costs: its price, never past what the buyer agreed to pay for it.
export const declaredCharge = (
  usage: InferenceUsage,
  offer: Pick<InferenceOfferV2, 'prices' | 'maxAtomic'>,
) => {
  const charge = chargeUsageV2(usage, offer.prices);
  const ceiling = BigInt(offer.maxAtomic);
  return String(charge < ceiling ? charge : ceiling);
};

function credibleOutput(result: Delivered) {
  const calls = result.toolCalls ?? [];
  return (
    textTokenBounds(deliveredParts(result).join('')).credible +
    FREE_METERING.declaredTemplateTokens * (1 + calls.length)
  );
}

export function overbilledKind(
  input: InferenceBuildInput,
  usage: InferenceUsage,
  result: Delivered,
): OverbilledKind | undefined {
  if (usage.outputTokens > credibleOutput(result))
    return OVERBILLED_KINDS.INFLATED;
  const limit = credibleInput(input);
  const excess = usage.inputTokens - limit;
  if (excess <= 0) return undefined;
  const { tokens, limitDivisor } = DECLARED_INPUT_SLIGHT_EXCESS;
  return excess <= Math.max(tokens, limit / limitDivisor)
    ? OVERBILLED_KINDS.SLIGHT
    : OVERBILLED_KINDS.INFLATED;
}

export function declaredInputAboveCeiling(
  input: InferenceBuildInput,
  result: Pick<InferenceResult, 'usage'>,
): boolean {
  const { inputTokens } = result.usage;
  return count(inputTokens) && inputTokens > inputCeiling(input);
}
