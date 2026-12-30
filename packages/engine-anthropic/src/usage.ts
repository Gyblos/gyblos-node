import {
  isJsonFields,
  providerCount,
  reportCachedInput,
} from '@gyblos/core/engine-provider';
import type { EngineInput } from '@gyblos/protocol/engine';

import { ANTHROPIC_INPUT_FIELDS } from './constants';

export interface MessageUsage {
  input: Partial<Record<(typeof ANTHROPIC_INPUT_FIELDS)[number], number>>;
  output?: number;
}

export function readUsage(
  usage: unknown,
  completion: MessageUsage,
  output: boolean,
) {
  if (!isJsonFields(usage)) return;
  for (const field of ANTHROPIC_INPUT_FIELDS)
    if (usage[field] !== undefined && usage[field] !== null)
      completion.input[field] = providerCount(usage[field]);
  if (output && usage.output_tokens !== undefined)
    completion.output = providerCount(usage.output_tokens);
}

export const inputTokensOf = (completion: MessageUsage) =>
  providerCount(
    Object.values(completion.input).reduce((sum, value) => sum + value, 0),
  );

export function finalUsageOf(
  input: EngineInput,
  completion: MessageUsage,
  outputTokens: number,
) {
  const inputTokens = inputTokensOf(completion);
  const cachedInputTokens = completion.input.cache_read_input_tokens;
  const cacheWriteInputTokens = completion.input.cache_creation_input_tokens;
  reportCachedInput(input, cachedInputTokens, inputTokens);
  return {
    inputTokens,
    outputTokens,
    ...(cachedInputTokens !== undefined && { cachedInputTokens }),
    ...(cacheWriteInputTokens !== undefined && { cacheWriteInputTokens }),
  };
}
