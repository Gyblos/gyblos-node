import {
  BATCH_METHODS,
  batchFail,
  type BatchChannelRequest,
  type verifyBatchQuote,
} from '@gyblos/protocol/batch-channel';
import {
  SESSION_CODES,
  type SessionSeller,
} from '@gyblos/protocol/payment-session';

import { isBlockSeller } from './batch-block-ports';
import { batchLiveOffer } from './batch-generation';
import { requireBlocksForLongRequest } from './seller-long-requests';
import type { SellerSessionOptions } from './seller-sessions';

export function requireSellerOffer(
  options: SellerSessionOptions,
  request: BatchChannelRequest,
  offer: Awaited<ReturnType<typeof verifyBatchQuote>>,
  blockMode: boolean,
  bound?: SessionSeller,
) {
  const opening = request.method === BATCH_METHODS.OPEN;
  const live = batchLiveOffer(offer, options.offers(), options.now(), opening);
  if (blockMode && !live.meter.stablePrefix)
    return batchFail(SESSION_CODES.UNAVAILABLE);
  requireBlocksForLongRequest(request, live, blockMode);
  if (
    offer.blockWindow &&
    (!blockMode || offer.blockWindow > (options.blockWindow ?? 1))
  )
    return batchFail(SESSION_CODES.BINDING);
  if (bound && isBlockSeller(bound) && bound.blockWindow !== offer.blockWindow)
    return batchFail(SESSION_CODES.BINDING);
}

export function usesWindow(method: BatchChannelRequest['method']) {
  return (
    method === BATCH_METHODS.PREPARE ||
    method === BATCH_METHODS.OPEN ||
    method === BATCH_METHODS.EXECUTE
  );
}
