import {
  cachedInput,
  elapsedNanoseconds,
  isJsonFields,
  providerCount,
  reportCachedInput,
  type JsonFields,
} from '@gyblos/core/engine-provider';
import type { EngineInput, RunningUsage } from '@gyblos/protocol/engine';
import { TOOL_CALLS_DONE } from '@gyblos/protocol/tools';

function outputDetails(usage: JsonFields, input: number, output: number) {
  const details = usage.completion_tokens_details;
  if (!isJsonFields(details)) return {};
  const reasoning = details.reasoning_tokens;
  if (
    typeof reasoning !== 'number' ||
    !Number.isSafeInteger(reasoning) ||
    reasoning < 0
  )
    return {};
  if (
    reasoning > 0 &&
    Number.isSafeInteger(usage.total_tokens) &&
    usage.total_tokens === input + output + reasoning
  )
    return { additionalOutputTokens: reasoning };
  return reasoning <= output ? { reasoningTokens: reasoning } : {};
}

export function providerUsage(usage: JsonFields) {
  const inputTokens = providerCount(usage.prompt_tokens);
  const outputTokens = providerCount(usage.completion_tokens);
  const details = usage.prompt_tokens_details;
  const reads = cachedInput(cachedTokensOf(usage), inputTokens);
  const written = isJsonFields(details)
    ? cachedInput(details.cache_write_tokens, inputTokens - (reads ?? 0))
    : undefined;
  return {
    inputTokens,
    outputTokens,
    ...(written !== undefined && { cacheWriteInputTokens: written }),
    ...outputDetails(usage, inputTokens, outputTokens),
  };
}

function cachedTokensOf(usage: JsonFields): unknown {
  const reads = isJsonFields(usage.prompt_tokens_details)
    ? (usage.prompt_tokens_details.cached_tokens ?? undefined)
    : undefined;
  const hits = usage.prompt_cache_hit_tokens ?? undefined;
  if (reads === undefined) return hits;
  return hits === undefined || reads === hits ? reads : undefined;
}

interface ReportedUsage {
  usage?: ReturnType<typeof providerUsage>;
  cached?: unknown;
  reads?: Pick<RunningUsage, 'cachedInputTokens'>;
}

export function readUsage(completion: ReportedUsage, usage: JsonFields) {
  completion.usage = providerUsage(usage);
  completion.cached = cachedTokensOf(usage);
  const { inputTokens } = completion.usage;
  const reads = cachedInput(completion.cached, inputTokens);
  completion.reads =
    inputTokens && reads !== undefined
      ? { cachedInputTokens: reads }
      : undefined;
}

export interface CountedCalls extends ReportedUsage {
  reasoning?: string;
  hidden: boolean;
  calls: readonly { arguments: string }[];
  firstCall?: { tokens: number; length: number };
}

export function runningCount(
  completion: CountedCalls,
  reported: ReturnType<typeof providerUsage>,
  fragments: { text: string; reasoning: string },
): RunningUsage {
  const { hidden, calls } = completion;
  const [first, second] = calls;
  const { inputTokens, reasoningTokens = 0 } = reported;
  const undelivered =
    completion.reasoning || fragments.reasoning ? 0 : reasoningTokens;
  const outputTokens = reported.outputTokens - undelivered;
  if (first && !second && !hidden)
    completion.firstCall = {
      tokens: outputTokens,
      length: first.arguments.length,
    };
  return hidden || first || !(fragments.text || fragments.reasoning)
    ? { inputTokens, ...completion.reads }
    : { inputTokens, outputTokens, ...completion.reads };
}

export function endAtFirstCall(
  completion: CountedCalls,
  { onRunningUsage }: Pick<EngineInput, 'onRunningUsage'>,
) {
  const { firstCall, calls, reads } = completion;
  if (reads) onRunningUsage?.(reads);
  if (firstCall && firstCall.length === calls[0]?.arguments.length)
    onRunningUsage?.({ firstCallTokens: firstCall.tokens });
  Object.assign(completion, {
    finish: TOOL_CALLS_DONE,
    usage: { inputTokens: 0, outputTokens: 0 },
  });
}

export function usageOf(
  usage: ReturnType<typeof providerUsage>,
  started: number,
  reportedCache: unknown,
) {
  const cachedInputTokens = cachedInput(reportedCache, usage.inputTokens);
  return {
    ...usage,
    ...(cachedInputTokens !== undefined && { cachedInputTokens }),
    totalDurationNs: elapsedNanoseconds(started),
    loadDurationNs: 0,
    inputDurationNs: 0,
    outputDurationNs: 0,
  };
}

export function finalUsageOf(
  input: Pick<EngineInput, 'onCachedInput'>,
  { usage, cached }: Required<Pick<ReportedUsage, 'usage' | 'cached'>>,
  started: number,
) {
  reportCachedInput(input, cached, usage.inputTokens);
  return usageOf(usage, started, cached);
}
