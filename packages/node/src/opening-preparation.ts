import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import type { OpeningProgress } from './batch-buyer-types';
import { UnsentChannelRequestError } from './buyer-channel-prepare';
import {
  ExpiredFundedQuoteError,
  openingProgress,
  UnopenedQuoteError,
} from './buyer-opening-retry';
import { bounded } from './operation';

export interface SellerPreparation {
  requestId: string;
  outcome: Promise<{ failure?: unknown }>;
}

export async function preparedOutcome<T>(
  preparing: Map<string, SellerPreparation>,
  [id, requestId]: [string, string],
  run: (started: () => void) => Promise<T>,
): Promise<T> {
  let settle!: (outcome: { failure?: unknown }) => void;
  const outcome = new Promise<{ failure?: unknown }>((resolve) => {
    settle = resolve;
  });
  const preparation = { requestId, outcome };
  const finish = (result: { failure?: unknown }) => {
    if (preparing.get(id) === preparation) preparing.delete(id);
    settle(result);
  };
  try {
    const value = await run(() => preparing.set(id, preparation));
    finish({});
    return value;
  } catch (failure) {
    finish({ failure });
    throw failure;
  }
}

export async function waitForPreparation(
  { outcome }: SellerPreparation,
  quote: SignedOfferV2,
  options: {
    now: () => number;
    onOpeningProgress?: (progress: OpeningProgress) => void;
  },
  signal: AbortSignal,
) {
  const { nodeId, requestId, expiresAt } = quote.offer;
  const progress = openingProgress((step) =>
    options.onOpeningProgress?.({ ...step, requestId }),
  );
  const ended = await progress.during(() => bounded(outcome, signal));
  if (options.now() < expiresAt) return;
  if ('failure' in ended) {
    if (ended.failure instanceof UnopenedQuoteError) throw ended.failure;
    throw new UnsentChannelRequestError(nodeId, ended.failure);
  }
  throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
}
