import type { SellerCandidate } from '@gyblos/core/seller-selection';
import { bounded } from '@gyblos/node/operation';
import { REASONING_LEVELS } from '@gyblos/protocol/constants';

import { PAID_BUYER_HTTP_MS } from './constants';
import type { BuyerSelectionConfig } from './selection-config';

const needsCount = (candidate: SellerCandidate) =>
  !candidate.free && candidate.reasoning === REASONING_LEVELS.OFF;

export async function settledConfig(
  config: BuyerSelectionConfig,
  candidates: readonly SellerCandidate[],
  signal?: AbortSignal,
): Promise<BuyerSelectionConfig> {
  if (!config.question || !candidates.some(needsCount)) return config;
  const inputTokens = await bounded(
    config.question.inputTokens(),
    signal ?? AbortSignal.timeout(PAID_BUYER_HTTP_MS),
  ).then(
    (tokens) => () => Promise.resolve(tokens),
    (error: unknown) => () => Promise.reject(error),
  );
  return {
    ...config,
    question: { maxTokens: config.question.maxTokens, inputTokens },
  };
}

export function channelSeller({
  request,
  previousSeller,
}: Pick<BuyerSelectionConfig, 'request' | 'previousSeller'>) {
  return request.maxAtomic === '0' ? undefined : previousSeller;
}
