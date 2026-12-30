import type {
  BatchBuyerPool,
  BatchPoolEntry,
} from '@gyblos/payments-upto/batch-session';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import type { MeteringPorts } from '@gyblos/protocol/engine';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import type { PreparedChannel } from './buyer-channel-prepare';
import {
  createPoolAdmissions,
  poolChannelBackend,
  type PoolLease,
} from './buyer-pool-admission';
import type { summarizePool } from './buyer-pool-summary';
import {
  createBuyerSessionManager,
  type BuyerSessionOptions,
} from './buyer-session';
import type {
  ExpiryOptions,
  startChannelReconciliation,
} from './channel-reconcile-job-expiry';
import type { PoolQuestion } from './channel-reconcile-job-freed';
import { bounded } from './operation';
import { markRequestDispatch } from './request-timing';

export type Options<Remote extends BatchDestination> = Omit<
  BuyerSessionOptions<Remote>,
  'inspect' | 'backend' | 'meter' | 'meterFor'
> &
  MeteringPorts & {
    inspect(): Promise<BatchPoolEntry[]>;
    pool(): Promise<BatchBuyerPool>;
    queueWhenFull?: boolean;
    askedAt?(requestId: string): number | undefined;
    question?(requestId: string): PoolQuestion | undefined;
    withdrawExpired?: ExpiryOptions['withdrawExpired'];
    probeOpening?: ExpiryOptions['probeOpening'];
    keysBlocked?: ExpiryOptions['keysBlocked'];
    operationMs?: number;
  };
export interface PoolState<Remote extends BatchDestination> {
  options: Options<Remote>;
  lifetime: AbortController;
  pool?: Promise<BatchBuyerPool>;
  managers: Map<string, ReturnType<typeof createBuyerSessionManager<Remote>>>;
  admission: ReturnType<typeof createPoolAdmissions>;
  closing?: Promise<void>;
  operationMs: number;
  reconciliation?: ReturnType<typeof startChannelReconciliation>;
  doubts?: { add(sellerNodeId: string): void };
}
export function catalog<Remote extends BatchDestination>(
  state: PoolState<Remote>,
) {
  if (!state.pool) {
    const current = state.options.pool();
    state.pool = current;
    void current.catch(() => {
      if (state.pool === current) state.pool = undefined;
    });
  }
  return bounded(state.pool, state.lifetime.signal);
}
export function resolveUnsent<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  id: string,
  requestId: string,
) {
  return state.admission.serial(async () =>
    (await (state.pool ?? catalog(state))).resolve(id, requestId),
  );
}
export async function awaitsDeposit<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  id: string,
) {
  try {
    return (await state.options.inspect()).some(
      ({ terms, stored }) =>
        terms.sellerNodeId === id &&
        stored?.openingPending &&
        stored.snapshot.cumulativeAtomic === '0',
    );
  } catch {
    return true;
  }
}
export async function releaseUnsent<Remote extends BatchDestination>(
  options: Options<Remote>,
  lease: PoolLease,
) {
  if (!lease.sent)
    await options
      .unsentRelease?.(lease.requestId)?.()
      .catch(() => undefined);
}
export async function resolveUnsentQuestion<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  id: string,
  requestId: string,
) {
  try {
    if (state.lifetime.signal.aborted) await state.managers.get(id)?.close();
    return await resolveUnsent(state, id, requestId);
  } catch {
    return false;
  }
}
export function manager<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  entry: BatchPoolEntry,
  preparation?: PreparedChannel,
) {
  const id = entry.terms.sellerNodeId;
  let found = state.managers.get(id);
  if (!found) {
    found = createBuyerSessionManager({
      ...state.options,
      authorizeRequest: undefined,
      joinedWindow: (request) =>
        Boolean(
          state.admission.leases.get(id)?.children.get(request)?.registered,
        ),
      recharger:
        entry.stored?.blockWindow && !state.options.recharger?.supportsWindow
          ? undefined
          : state.options.recharger,
      preparation,
      transport: {
        ...state.options.transport,
        beforeExecute: (request, path) => {
          state.admission.beforeExecute(id, request.quote.offer.requestId);
          markRequestDispatch(path);
          state.options.transport?.beforeExecute?.(request, path);
          if (request.quote.offer.blockWindow) state.admission.advance(id);
        },
      },
      inspect: async (signal = state.lifetime.signal) => {
        signal.throwIfAborted();
        const pool = await bounded(catalog(state), signal);
        signal.throwIfAborted();
        return (await bounded(pool.list(), signal)).find(
          (entry) => entry.terms.sellerNodeId === id,
        )?.stored;
      },
      backend: async () =>
        poolChannelBackend(
          await catalog(state),
          id,
          state.admission.releases.freed.heldFrom,
        ),
    });
    state.managers.set(id, found);
  }
  return found;
}
export async function previousLanded<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  quote: SignedOfferV2,
  signal: AbortSignal,
) {
  const existing = (await (await catalog(state)).list()).find(
    (entry) => entry.terms.sellerNodeId === quote.offer.nodeId,
  );
  if (!existing?.stored?.openingPending) return false;
  const host = manager(state, existing);
  if (!(await host.waitOpening(quote, signal))) return false;
  if (existing.requestId === null && !existing.uncertain)
    await host.recordLanded();
  return true;
}
export function maintained<Remote extends BatchDestination, T>(
  state: PoolState<Remote>,
  signal: AbortSignal,
  run: (ports: Parameters<typeof summarizePool>[0]) => Promise<T>,
  sellerNodeId?: string,
) {
  const ports: Parameters<typeof summarizePool>[0] = {
    ...state.options,
    pool: () => catalog(state),
    host: (entry) => manager(state, entry),
    touch: state.admission.touch,
    lifetime: state.lifetime.signal,
    operationMs: state.operationMs,
  };
  return sellerNodeId
    ? state.admission.maintainSeller(() => run(ports))
    : state.admission.maintain(() => run(ports), signal);
}
