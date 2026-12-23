// Shared per-request routing over trusted selection/execution ports; no payment SDK or persistence.
import { TRANSPORT_LIMITS } from '@gyblos/config';
import {
  BuyerRoutingError,
  fallbackPriceCeilings,
  type BuyerRoutingPolicy,
} from '@gyblos/core/buyer-routing';
import {
  BUYER_BUSY_POLICIES,
  BUYER_ROUTING_CODES,
} from '@gyblos/core/constants';
import { OFFER_PRICING_KINDS } from '@gyblos/protocol/constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';

import { PaidBuyerError, UnsentSellerBusyError } from './buyer-paid-error';
import {
  buyerQuoteKind,
  executeBuyerQuote,
  listedPrices,
  type BuyerQuoteDependencies,
  type BuyerQuoteWinner,
} from './buyer-quote-execution';
import { resumeDeferred, selectionExclusions } from './buyer-routing-defer';
import {
  createBuyerQueue,
  createIdleWaiters,
  createQuoteQueue,
} from './buyer-routing-queue';
import {
  createRoutingReferences,
  exceedsCeilings,
  nextQuoteCeilings,
  type BuyerRouteScope,
  type BuyerRouteSelection,
  type QuestionBound,
} from './buyer-routing-reference';
import {
  busy,
  deferLocal,
  fallback,
  idle,
  occupied,
  onlyUnresolved,
  skipDoubtful,
  unresolved,
  waitForSeller,
  type RouteRequest,
} from './buyer-routing-wait';
import { PAID_BUYER_CODES } from './constants';
import { bounded } from './operation';

export type { BuyerRouteScope, BuyerRouteSelection, QuestionBound };
export { UnsentSellerBusyError } from './buyer-paid-error';
export interface BuyerRouteOptions<
  S extends BuyerRouteScope = BuyerRouteScope,
> {
  policy: BuyerRoutingPolicy;
  now?: () => number;
  pinnedNodeId?: string;
  priceCeilings: TokenPricesV2;
  unresolved(nodeId: string): Promise<boolean>;
  noCandidates?(error: unknown): boolean;
  // Trusted host: a fresh signed reference for only `scope`'s listing (none without one), identity/replay verified.
  reference(
    nodeId: string,
    signal: AbortSignal,
    scope: S | undefined,
  ): Promise<TokenPricesV2 | undefined>;
}
export interface BuyerRoutePorts<T> {
  sellerWait?(waiting: boolean): void;
  takeFreeResend?(): boolean;
  takeRefusal?(): boolean;
  relist?(error: unknown, signal: AbortSignal): Promise<boolean>;
  // Trusted execution port ends queue time immediately before its first possible prompt write.
  free(
    winner: BuyerQuoteWinner,
    signal: AbortSignal,
    sending?: () => void,
  ): Promise<T | undefined>;
  paid(
    winner: BuyerQuoteWinner,
    signal: AbortSignal,
    sending?: () => void,
    progress?: () => void,
    routeCeilings?: TokenPricesV2,
  ): Promise<T | undefined>;
  select(
    excluded: ReadonlySet<string>,
    signal: AbortSignal,
    policy: BuyerRouteSelection,
  ): ReturnType<BuyerQuoteDependencies<T>['select']>;
}
interface State {
  options: BuyerRouteOptions;
  references: ReturnType<typeof createRoutingReferences>;
  owners: Map<string, symbol>;
  requests: Set<symbol>;
  pending: Set<Promise<unknown>>;
  lifetime: AbortController;
  selection: ReturnType<typeof createQuoteQueue>;
  queue: ReturnType<typeof createBuyerQueue>;
  idlers: ReturnType<typeof createIdleWaiters>;
}
interface Request<T> extends RouteRequest {
  progress?: () => void;
  ports: BuyerRoutePorts<T>;
}
async function select<T>(
  state: State,
  request: Request<T>,
  excluded: ReadonlySet<string>,
  signal: AbortSignal,
): Promise<BuyerQuoteWinner> {
  while (true) {
    const current = request.wait?.signal ?? signal;
    current.throwIfAborted();
    const pinned = request.pinnedNodeId;
    if (pinned && occupied(state, request, pinned)) {
      if (state.options.policy.onBusy === BUYER_BUSY_POLICIES.WAIT) {
        if (!(await waitForSeller(state, request, pinned, signal))) continue;
      } else if (
        deferLocal(
          state,
          request,
          pinned,
          state.references.get(
            pinned,
            state.owners.get(pinned),
            request.scope?.key,
          ),
        ) &&
        !(await idle(state, request, pinned, signal))
      )
        continue;
    }
    const checking = request.wait?.signal ?? signal;
    const running = state.selection.run(request.scope?.key, () => {
      checking.throwIfAborted();
      return request.ports.select(
        selectionExclusions(excluded, request),
        checking,
        {
          priceCeilings: request.priceCeilings,
          pinnedNodeId: request.pinnedNodeId,
          waitingFor: request.waitingFor,
        },
      );
    });
    try {
      return await bounded(running, checking);
    } catch (error) {
      const deferred = request.deferred?.[0];
      if (
        deferred &&
        !(error instanceof UnsentSellerBusyError) &&
        state.options.noCandidates?.(error)
      ) {
        checking.throwIfAborted();
        resumeDeferred(request, deferred);
        await idle(state, request, deferred.nodeId, signal, deferred.remote);
        continue;
      }
      if (await request.ports.relist?.(error, checking)) continue;
      if (request.doubted && state.options.noCandidates?.(error))
        throw new PaidBuyerError(PAID_BUYER_CODES.UNRESOLVED);
      if (!(error instanceof UnsentSellerBusyError)) throw error;
      checking.throwIfAborted();
      if (state.options.policy.onBusy === BUYER_BUSY_POLICIES.REJECT)
        return busy();
      if (state.options.policy.onBusy === BUYER_BUSY_POLICIES.WAIT) {
        await waitForSeller(state, request, error.nodeId, signal, true);
        continue;
      }
      const reference = await state.options.reference(
        error.nodeId,
        signal,
        request.scope,
      );
      checking.throwIfAborted();
      if (!error.waitable) fallback(state, request, error.nodeId, reference);
      else if (deferLocal(state, request, error.nodeId, reference, true))
        await idle(state, request, error.nodeId, signal, true);
    }
  }
}
async function refreshWaiting<T>(
  state: State,
  request: Request<T>,
  winner: BuyerQuoteWinner,
  signal: AbortSignal,
  remote = false,
): Promise<T | undefined> {
  const { priceCeilings } = request;
  request.priceCeilings = fallbackPriceCeilings(
    state.options.policy,
    listedPrices(winner),
    priceCeilings,
  )!;
  if (!(await waitForSeller(state, request, winner.nodeId, signal, remote))) {
    request.priceCeilings = priceCeilings;
    return undefined;
  }
  return retrySeller(state, request, winner, signal);
}
async function retrySeller<T>(
  state: State,
  request: Request<T>,
  winner: BuyerQuoteWinner,
  signal: AbortSignal,
): Promise<T | undefined> {
  const fresh = await select(state, request, new Set(), signal);
  if (request.doubted?.has(winner.nodeId)) return undefined;
  if (fresh.nodeId !== winner.nodeId)
    throw new BuyerRoutingError(BUYER_ROUTING_CODES.INVALID);
  const kind = buyerQuoteKind(fresh.quote);
  return attempt(
    state,
    request,
    fresh,
    signal,
    kind === OFFER_PRICING_KINDS.FREE ? request.ports.free : request.ports.paid,
  );
}
async function busyWinner<T>(
  state: State,
  request: Request<T>,
  winner: BuyerQuoteWinner,
  signal: AbortSignal,
): Promise<T | undefined> {
  if (state.options.policy.onBusy === BUYER_BUSY_POLICIES.WAIT)
    return refreshWaiting(state, request, winner, signal);
  if (!deferLocal(state, request, winner.nodeId, listedPrices(winner)))
    return undefined;
  if (!(await idle(state, request, winner.nodeId, signal))) return undefined;
  return retrySeller(state, request, winner, signal);
}
async function attempt<T>(
  state: State,
  request: Request<T>,
  winner: BuyerQuoteWinner,
  signal: AbortSignal,
  run: BuyerRoutePorts<T>['paid'],
) {
  const prices = listedPrices(winner);
  request.retrying = undefined;
  if (exceedsCeilings(winner, request.priceCeilings)) return busy();
  if (occupied(state, request, winner.nodeId))
    return busyWinner(state, request, winner, signal);
  if (
    await bounded(
      unresolved(state, winner.nodeId),
      request.wait?.signal ?? signal,
    )
  )
    return void skipDoubtful(state, request, winner.nodeId);
  (request.wait?.signal ?? signal).throwIfAborted();
  if (occupied(state, request, winner.nodeId))
    return busyWinner(state, request, winner, signal);
  request.wait?.signal.throwIfAborted();
  request.kind = buyerQuoteKind(winner.quote);
  state.owners.set(winner.nodeId, request.owner);
  state.references.remember(winner, request.owner, request.scope?.key);
  try {
    const current = request.wait?.signal ?? signal;
    const sending = () => {
      current.throwIfAborted();
      request.wait?.dispose();
      request.wait = undefined;
      if (request.waitingFor) request.pinnedNodeId = state.options.pinnedNodeId;
      request.waitingFor = undefined;
      request.progress?.();
    };
    const result = await run(
      winner,
      current,
      sending,
      request.progress,
      request.priceCeilings,
    );
    if (result === undefined && !request.ports.takeRefusal?.())
      request.priceCeilings = nextQuoteCeilings(
        state.options.policy,
        winner,
        request.priceCeilings,
        request.kind === OFFER_PRICING_KINDS.FREE &&
          request.ports.takeFreeResend?.() === true,
      );
    return result;
  } catch (error) {
    if (
      !(error instanceof UnsentSellerBusyError) ||
      error.nodeId !== winner.nodeId
    ) {
      const current = request.wait?.signal ?? signal;
      await bounded(unresolved(state, winner.nodeId), current);
      current.throwIfAborted();
      throw error;
    }
    signal.throwIfAborted();
    if (state.options.policy.onBusy === BUYER_BUSY_POLICIES.WAIT)
      return await refreshWaiting(state, request, winner, signal, true);
    if (!error.waitable) {
      fallback(state, request, winner.nodeId, prices);
      return undefined;
    }
    if (!deferLocal(state, request, winner.nodeId, prices, true))
      return undefined;
    if (!(await idle(state, request, winner.nodeId, signal, true)))
      return undefined;
    return await retrySeller(state, request, winner, signal);
  } finally {
    state.references.clear(winner.nodeId, request.owner);
    state.queue.release(winner.nodeId, request.owner);
  }
}
function run<T>(
  state: State,
  ports: BuyerRoutePorts<T>,
  external: AbortSignal,
  scope?: BuyerRouteScope,
) {
  const request: Request<T> = {
    ports,
    excluded: new Set(),
    owner: Symbol(),
    scope,
    pinnedNodeId: state.options.pinnedNodeId,
    priceCeilings: { ...(scope?.priceCeilings ?? state.options.priceCeilings) },
  };
  const signal = AbortSignal.any([external, state.lifetime.signal]);
  const operation = executeBuyerQuote(
    {
      enter: () => {
        signal.throwIfAborted();
        if (state.requests.size >= TRANSPORT_LIMITS.maxConcurrent)
          return busy();
        state.requests.add(request.owner);
        return () => state.requests.delete(request.owner);
      },
      unresolved: () => onlyUnresolved(state, request),
      retry: (nodeId) => request.retrying === nodeId,
      select: (excluded, current) => select(state, request, excluded, current),
      free: (winner, current, progress) => {
        request.progress = progress;
        return attempt(state, request, winner, current, ports.free);
      },
      paid: (winner, current, progress) => {
        request.progress = progress;
        return attempt(state, request, winner, current, ports.paid);
      },
    },
    signal,
  );
  const pending = operation
    .then((result) => ({ ...result, kind: request.kind ?? result.kind }))
    .finally(() => {
      request.wait?.dispose();
      for (const [nodeId, owner] of [...state.owners])
        if (owner === request.owner) {
          state.references.clear(nodeId, owner);
          state.queue.release(nodeId, owner);
        }
    });
  state.pending.add(pending);
  void pending.then(
    () => state.pending.delete(pending),
    () => state.pending.delete(pending),
  );
  return pending;
}
export function createBuyerRouter<S extends BuyerRouteScope = BuyerRouteScope>(
  options: BuyerRouteOptions<S>,
) {
  const owners = new Map<string, symbol>();
  const idlers = createIdleWaiters(owners);
  const state: State = {
    options: options as BuyerRouteOptions,
    references: createRoutingReferences(options.now),
    owners,
    queue: createBuyerQueue(owners, idlers.notify),
    idlers,
    requests: new Set(),
    pending: new Set(),
    lifetime: new AbortController(),
    selection: createQuoteQueue(),
  };
  return {
    activeRequests: () => state.requests.size,
    execute: <T>(ports: BuyerRoutePorts<T>, signal: AbortSignal, scope?: S) =>
      run(state, ports, signal, scope),
    async close() {
      state.lifetime.abort();
      state.queue.cancel(state.lifetime.signal.reason);
      while (state.pending.size) await Promise.allSettled([...state.pending]);
      await state.selection.drain();
      state.queue.dispose();
    },
  };
}
