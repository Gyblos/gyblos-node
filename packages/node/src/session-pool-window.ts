import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import {
  verifyUnsentPoolQuote,
  withChannelAuthorization,
} from './buyer-channel-prepare';
import type { PoolLease } from './buyer-pool-admission';
import { waitForPreparation } from './opening-preparation';
import { catalog, type PoolState } from './session-pool-state';

export async function acquireTurn<R extends BatchDestination>(
  state: PoolState<R>,
  quote: SignedOfferV2,
  signal: AbortSignal,
) {
  const { nodeId, requestId, expiresAt } = quote.offer;
  const { preparing } = state.admission;
  for (let first = preparing.get(nodeId); first; first = preparing.get(nodeId))
    await waitForPreparation(first, quote, state.options, signal);
  return state.admission.acquire(
    nodeId,
    requestId,
    signal,
    expiresAt,
    state.options.now,
    () => state.managers.get(nodeId)?.negotiatedWidth() ?? 1,
    state.options.openingSupportsBlocks ? quote.offer.blockWindow : undefined,
    state.options.queueWhenFull,
  );
}

export function streamWindow<R extends BatchDestination>(
  state: PoolState<R>,
  id: string,
  deliver?: (text: string, reasoning?: boolean) => Promise<void>,
) {
  if (!deliver) return undefined;
  return async (text: string, reasoning?: boolean) => {
    const wake = setImmediate(() => state.admission.advance(id));
    try {
      await deliver(text, reasoning);
    } finally {
      clearImmediate(wake);
    }
  };
}

export async function joinWindow<R extends BatchDestination>(
  state: PoolState<R>,
  lease: PoolLease,
  quote: SignedOfferV2,
  input: FreeExecutionBuildInput,
  signal: AbortSignal,
  onDelta?: (text: string, reasoning?: boolean) => Promise<void>,
) {
  const id = quote.offer.nodeId;
  const host = state.managers.get(id);
  const root = state.admission.leases.get(id);
  const row = (await (await catalog(state)).list()).find(
    (entry) => entry.terms.sellerNodeId === id,
  );
  if (
    !host ||
    !row ||
    !root ||
    root.children.get(lease.requestId) !== lease ||
    row.requestId !== root.requestId ||
    row.terms.owner !== quote.offer.owner
  )
    return sessionFail(SESSION_CODES.BUSY);
  await verifyUnsentPoolQuote(
    quote,
    row.terms,
    state.options.endpoint.id().toString(),
    state.options.now(),
  );
  return withChannelAuthorization(
    state.options.authorizeRequest,
    quote,
    signal,
    async (release) => {
      try {
        state.admission.check(id);
        if (!root.finished && !host.sharing())
          return sessionFail(SESSION_CODES.BUSY);
      } catch (error) {
        await release?.().catch(() => undefined);
        throw error;
      }
      lease.registered = true;
      return host.execute(quote, input, signal, onDelta);
    },
  );
}

export async function finishWindow<R extends BatchDestination>(
  state: PoolState<R>,
  id: string,
  lease: PoolLease,
) {
  const root = state.admission.leases.get(id);
  lease.finished = true;
  if (
    !root?.finished ||
    [...root.children.values()].some((child) => !child.finished) ||
    state.admission.isBlocked(id)
  )
    return;
  const settled = await catalog(state)
    .then((pool) => pool.resolve(id))
    .catch(() => false);
  if (!settled) await doubt(state, id);
}

export async function doubt<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  id: string,
) {
  state.admission.uncertain(id);
  await state.admission
    .serial(async () => {
      await (await catalog(state)).resolve(id);
    })
    .catch(() => undefined);
}

export async function handleWindowFailure<R extends BatchDestination>(
  state: PoolState<R>,
  id: string,
  lease: PoolLease,
) {
  const verified =
    lease.sent &&
    (await state.managers
      .get(id)
      ?.acceptedPrefix(lease.requestId)
      .catch(() => false));
  if (!lease.joined && !lease.children.size && !verified) return false;
  if (lease.sent && !verified) state.admission.uncertain(id);
  await finishWindow(state, id, lease);
  return true;
}

export function poolWidth<R extends BatchDestination>(state: PoolState<R>) {
  let width = 1;
  for (const host of state.managers.values())
    width = Math.max(width, host.negotiatedWidth());
  return width;
}
