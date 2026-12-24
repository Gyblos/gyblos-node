import { questionMaximumAtomic } from '@gyblos/core/pricing-v2';
import type { SellerCandidate } from '@gyblos/core/seller-selection';
import { bounded } from '@gyblos/node/operation';

import { PAID_BUYER_HTTP_MS } from './constants';
import type { BuyerSelectionConfig } from './selection-config';

export async function settledConfig(
  config: BuyerSelectionConfig,
  candidates: readonly SellerCandidate[],
  signal?: AbortSignal,
): Promise<BuyerSelectionConfig> {
  if (!config.question || candidates.every((candidate) => candidate.free))
    return config;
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

export async function questionCeiling(
  { question }: BuyerSelectionConfig,
  candidate: SellerCandidate,
  ceiling: string,
) {
  if (!question) return ceiling;
  const inputTokens = await question.inputTokens().catch(() => undefined);
  if (inputTokens === undefined) return ceiling;
  const { inputAtomicPerMtok, outputAtomicPerMtok } = candidate.listing.pricing;
  return questionMaximumAtomic(
    inputTokens,
    question.maxTokens,
    { inputAtomicPerMtok, outputAtomicPerMtok },
    ceiling,
  );
}
