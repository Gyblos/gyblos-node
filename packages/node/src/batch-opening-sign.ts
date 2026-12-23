import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { batchFail } from '@gyblos/protocol/batch-channel';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import { validateOfferV2Time } from '@gyblos/protocol/offer-v2';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import { isBlockBuyer } from './batch-block-ports';
import type { BuyerBatchContext } from './batch-buyer-types';

export function verifyOpeningTime(
  quote: SignedOfferV2,
  expiresAt: number,
  now: number,
) {
  validateOfferV2Time(quote.offer, now);
  if (now >= expiresAt) return batchFail(SESSION_CODES.LIMIT);
}
export function openSessionBuyer<Remote extends BatchDestination>(
  { options, terms }: BuyerBatchContext<Remote>,
  quote: SignedOfferV2,
  blocks: boolean,
  signal: AbortSignal,
) {
  const { buyer, now } = options;
  const check = () => {
    signal.throwIfAborted();
    verifyOpeningTime(quote, terms.expiresAt, now());
    if (
      buyer.snapshot().cumulativeAtomic === '0' &&
      quote.offer.expiresAt - now() < BATCH_SESSION_DEFAULTS.openingQuoteMs
    )
      return batchFail(PAID_EXECUTION_CODES.EXPIRED);
  };
  if (blocks && isBlockBuyer(buyer)) return buyer.open(check, true);
  return buyer.open(check);
}
