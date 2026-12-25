import {
  elapsedNanoseconds,
  isJsonFields,
  providerCount,
  type JsonFields,
} from '@gyblos/core/engine-provider';
import { TOOL_CALLS_DONE } from '@gyblos/protocol/tools';

export function reasoningTokensOf(details: unknown, completionTokens: number) {
  if (!isJsonFields(details)) return {};
  const reasoning = details.reasoning_tokens;
  return typeof reasoning === 'number' &&
    Number.isSafeInteger(reasoning) &&
    reasoning >= 0 &&
    reasoning <= completionTokens
    ? { reasoningTokens: reasoning }
    : {};
}

export function providerUsage(usage: JsonFields) {
  const inputTokens = providerCount(usage.prompt_tokens);
  const outputTokens = providerCount(usage.completion_tokens);
  const reported = reasoningTokensOf(
    usage.completion_tokens_details,
    outputTokens,
  );
  const { reasoningTokens = 0 } = reported;
  const outside =
    reasoningTokens > 0 &&
    usage.total_tokens === inputTokens + outputTokens + reasoningTokens;
  return { inputTokens, outputTokens, ...(outside ? {} : reported) };
}

export const FIRST_CALL_ENDED = {
  finish: TOOL_CALLS_DONE,
  usage: { inputTokens: 0, outputTokens: 0 },
} as const;

export function usageOf(
  usage: ReturnType<typeof providerUsage>,
  started: number,
) {
  return {
    ...usage,
    totalDurationNs: elapsedNanoseconds(started),
    loadDurationNs: 0,
    inputDurationNs: 0,
    outputDurationNs: 0,
  };
}
