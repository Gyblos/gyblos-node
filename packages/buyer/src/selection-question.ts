import { bounded } from '@gyblos/node/operation';

import type { BuyerSelectionConfig } from './selection-config';

export async function settledConfig(
  config: BuyerSelectionConfig,
  signal?: AbortSignal,
): Promise<BuyerSelectionConfig> {
  if (!config.question) return config;
  const inputTokens = await bounded(
    config.question.inputTokens(),
    signal ?? new AbortController().signal,
  ).then(
    (tokens) => () => Promise.resolve(tokens),
    (error: unknown) => () => Promise.reject(error),
  );
  return {
    ...config,
    question: { maxTokens: config.question.maxTokens, inputTokens },
  };
}
