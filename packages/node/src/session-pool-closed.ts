import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import {
  PaymentSessionError,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';
import {
  createDiagnostics,
  diagnosticCause,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import {
  UnsentChannelRequestError,
  UnsentSellerChoiceError,
} from './buyer-channel-prepare';
import {
  ClosedChannelQuoteError,
  openingProgress,
  openingSink,
  UnsentSessionPreflightError,
} from './buyer-opening-retry';
import { endedChannel } from './buyer-pool-return';
import { BUYER_PREVIOUS_CLOSE_DIAGNOSTICS } from './constants';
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

async function provenClose<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  quote: SignedOfferV2,
  signal: AbortSignal,
) {
  let cause: unknown;
  const credited = await closeCredited(state, quote, signal).catch(
    (error: unknown) => {
      cause = error;
      return false;
    },
  );
  if (!credited && !signal.aborted)
    reportUnfinished(state.options.diagnostics, cause);
  return credited;
}

function reportUnfinished(sink: DiagnosticSink | undefined, error?: unknown) {
  const { component, operation, phases, codes } =
    BUYER_PREVIOUS_CLOSE_DIAGNOSTICS;
  createDiagnostics({
    component,
    operation,
    phases: Object.values(phases),
    codes: Object.values(codes),
    sink,
  })
    .start()
    .report({
      phase: phases.CLOSE,
      code: codes.UNFINISHED,
      ...(error !== undefined && { cause: diagnosticCause(error) }),
    });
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
  const credited = await provenClose(state, quote, signal);
  signal.throwIfAborted();
  if (credited) throw new ClosedChannelQuoteError(nodeId);
  throw new UnsentChannelRequestError(
    nodeId,
    new PaymentSessionError(SESSION_CODES.CLOSED),
  );
}

export function closedBeforeQuestion(nodeId: string) {
  return (error: unknown): never => {
    if (
      error instanceof PaymentSessionError &&
      error.code === SESSION_CODES.CLOSED
    )
      throw new UnsentChannelRequestError(nodeId, error);
    throw error;
  };
}

async function foundClosed<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  nodeId: string,
  error: unknown,
  signal: AbortSignal,
) {
  if (error instanceof UnsentSessionPreflightError)
    return error.code === SESSION_CODES.CLOSED;
  if (
    !(error instanceof UnsentSellerChoiceError) ||
    error.code !== SESSION_CODES.CLOSED
  )
    return false;
  const stored = (await sellerEntry(state, nodeId, signal))?.stored;
  return (
    !!stored?.snapshot.channelId &&
    !stored.retiredSellerNodeIds?.includes(nodeId) &&
    !state.options.retired?.(stored.snapshot.channelId)
  );
}

export async function closedChannelError<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  quote: SignedOfferV2,
  signal: AbortSignal,
  error: unknown,
) {
  const { nodeId } = quote.offer;
  if (
    !(await foundClosed(state, nodeId, error, signal).catch(() => false)) ||
    !(await provenClose(state, quote, signal))
  )
    return error;
  return new ClosedChannelQuoteError(nodeId);
}
