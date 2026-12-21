import {
  isJsonFields,
  providerCount,
  type JsonFields,
} from '@gyblos/core/engine-provider';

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
  const outputTokens = providerCount(usage.completion_tokens);
  return {
    inputTokens: providerCount(usage.prompt_tokens),
    outputTokens,
    ...reasoningTokensOf(usage.completion_tokens_details, outputTokens),
  };
}
