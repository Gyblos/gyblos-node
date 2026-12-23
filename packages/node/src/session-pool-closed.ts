import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import {
  PaymentSessionError,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import { openingSink } from './batch-buyer-execution';
import { UnsentChannelRequestError } from './buyer-channel-prepare';
import {
  ClosedChannelQuoteError,
  openingProgress,
  UnsentSessionPreflightError,
} from './buyer-opening-retry';
import { endedChannel } from './buyer-pool-return';
import { bounded } from './operation';
import { catalog, manager, type PoolState } from './session-pool-state';

async function sellerEntry<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  nodeId: string,
  signal: AbortSignal,
) {
  const pool = await bounded(catalog(state), signal);
  return (await bounded(pool.list(), signal)).find(
    (entry) => entry.terms.sellerNodeId === nodeId,
  );
}

async function closeCredited<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  { offer }: SignedOfferV2,
  signal: AbortSignal,
) {
  const entry = await sellerEntry(state, offer.nodeId, signal);
  if (!entry?.stored) return false;
  const settled = await openingProgress(
    openingSink(state.options.onOpeningProgress, offer.requestId),
  ).during(() => {
    const host = manager(state, entry);
    return endedChannel(entry, state.options.now()) && !entry.stored?.settling
      ? host.finishClose(signal)
      : host.awaitClose(signal);
  });
  return (
    settled !== undefined &&
    (await (
      await catalog(state)
    ).resolve(offer.nodeId, undefined, settled.channelId, null))
  );
}

export async function finishPreviousClose<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  quote: SignedOfferV2,
  signal: AbortSignal,
) {
  const { nodeId } = quote.offer;
  const entry = await sellerEntry(state, nodeId, signal);
  if (
    !endedChannel(entry, state.options.now()) ||
    state.options.retired?.(entry?.stored?.snapshot.channelId ?? '')
  )
    return;
  const credited = await closeCredited(state, quote, signal).catch(() => false);
  signal.throwIfAborted();
  if (credited) throw new ClosedChannelQuoteError(SESSION_CODES.CLOSED);
  throw new UnsentChannelRequestError(
    nodeId,
    new PaymentSessionError(SESSION_CODES.CLOSED),
  );
}

export async function closedChannelError<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  quote: SignedOfferV2,
  signal: AbortSignal,
  error: unknown,
) {
  if (
    !(error instanceof UnsentSessionPreflightError) ||
    error.code !== SESSION_CODES.CLOSED ||
    !(await closeCredited(state, quote, signal).catch(() => false))
  )
    return error;
  return new ClosedChannelQuoteError(SESSION_CODES.CLOSED);
}
