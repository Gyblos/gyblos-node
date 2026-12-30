import { BUYER_ROUTING_DEFAULTS } from '@gyblos/config/buyer-routing';
import {
  BuyerRoutingError,
  fallbackPriceCeilings,
  type BuyerRoutingPolicy,
} from '@gyblos/core/buyer-routing';
import {
  BUYER_BUSY_POLICIES,
  BUYER_ROUTING_CODES,
} from '@gyblos/core/constants';
import type { OfferPricingKind } from '@gyblos/protocol/constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';

import { PaidBuyerError, UnsentSellerBusyError } from './buyer-paid-error';
import type { AnswerClock, BuyerQuoteWinner } from './buyer-quote-execution';
import {
  deferAgain,
  deferBusy,
  resumeDeferred,
  type DeferringRequest,
} from './buyer-routing-defer';
import {
  waitForRemoteSeller,
  type BuyerWaitScope,
  type createBuyerQueue,
  type createIdleWaiters,
} from './buyer-routing-queue';
import {
  ceilingsFor,
  exceedsRaised,
  type BuyerRouteScope,
  type BuyerRouteSelection,
  type RaisedCeilings,
} from './buyer-routing-reference';
import { BUYER_PAID_TIMEOUTS, PAID_BUYER_CODES } from './constants';
import { bounded } from './operation';

export interface RouteCore {
  options: {
    now?(): number;
    policy: BuyerRoutingPolicy;
    pinnedNodeId?: string;
    priceCeilings: TokenPricesV2;
    sharing?(nodeId: string): boolean;
    unresolved(nodeId: string): Promise<boolean>;
    noCandidates?(error: unknown): boolean;
  };
  owners: Map<string, symbol>;
  queue: ReturnType<typeof createBuyerQueue>;
  idlers: ReturnType<typeof createIdleWaiters>;
}
export interface RouteWaitPorts {
  hold?(): (() => void) | undefined;
  sellerBusy?(busy: boolean): void;
  busySellers?(): ReadonlySet<string>;
  relist?(error: unknown, signal: AbortSignal): Promise<boolean>;
}
export interface RouteRequest
  extends BuyerRouteSelection, DeferringRequest, RaisedCeilings {
  ports: RouteWaitPorts;
  clock?: AnswerClock;
  refusal?: UnsentSellerBusyError;
  startedAt: number;
  refusedAt?: number;
  lastRefusal?: UnsentSellerBusyError;
  busySellers?: Set<string>;
  excluded: Set<string>;
  owner: symbol;
  granted?: string;
  scope?: BuyerRouteScope;
  wait?: BuyerWaitScope;
  kind?: OfferPricingKind;
  doubted?: Set<string>;
}

const maximumCeilings = ({ options }: RouteCore, { scope }: RouteRequest) =>
  scope?.priceCeilings ?? options.priceCeilings;
export const exceedsRoute = (
  state: RouteCore,
  request: RouteRequest,
  winner: BuyerQuoteWinner,
) => exceedsRaised(request, winner, maximumCeilings(state, request));
export function selectionPolicy(
  state: RouteCore,
  request: RouteRequest,
): BuyerRouteSelection {
  return {
    priceCeilings: ceilingsFor(request, request.pinnedNodeId),
    maximumCeilings: maximumCeilings(state, request),
    pinnedNodeId: request.pinnedNodeId,
    waitingFor: request.waitingFor,
    ...(request.deferred?.length ? { sellerBusy: true } : {}),
  };
}

export function busy(): never {
  throw new BuyerRoutingError(BUYER_ROUTING_CODES.BUSY);
}
function noteRefusal(request: RouteRequest, refusal: UnsentSellerBusyError) {
  request.lastRefusal = refusal;
  if (!refusal.unreached)
    (request.busySellers ??= new Set()).add(refusal.nodeId);
}
function rejectUnreachedLast({ lastRefusal, busySellers }: RouteRequest) {
  if (!lastRefusal?.unreached) return;
  const others = new Set(busySellers);
  others.delete(lastRefusal.nodeId);
  if (others.size === 0) throw lastRefusal;
}
export function limitRefusals(
  { options }: RouteCore,
  request: RouteRequest,
  refusal: UnsentSellerBusyError,
) {
  const { onBusy, queueWaitMs } = options.policy;
  const now = (options.now ?? Date.now)();
  request.refusedAt ??= now;
  noteRefusal(request, refusal);
  if (onBusy === BUYER_BUSY_POLICIES.REJECT) rejectUnreachedLast(request);
  if (onBusy !== BUYER_BUSY_POLICIES.WAIT) return;
  const end = request.refusedAt + queueWaitMs;
  if (now + BUYER_ROUTING_DEFAULTS.queuePollMs >= end)
    rejectUnreachedLast(request);
  if (now >= end) return busy();
}
function limitWait({ options }: RouteCore, request: RouteRequest) {
  const { queuePollMs, queueReserveMs } = BUYER_ROUTING_DEFAULTS;
  const now = (options.now ?? Date.now)();
  const end =
    request.startedAt + BUYER_PAID_TIMEOUTS.requestMs - queueReserveMs;
  if (now + queuePollMs < end) return;
  rejectUnreachedLast(request);
  return busy();
}
export function fallback(
  state: RouteCore,
  request: RouteRequest,
  nodeId: string,
  reference: TokenPricesV2 | undefined,
) {
  const policy = state.options.policy;
  if (
    policy.onBusy !== BUYER_BUSY_POLICIES.REROUTE ||
    (state.options.pinnedNodeId === nodeId && !policy.allowPinnedFallback)
  )
    return busy();
  const limits = fallbackPriceCeilings(
    policy,
    reference,
    request.priceCeilings,
  );
  if (!limits || request.excluded.has(nodeId)) return busy();
  request.priceCeilings = limits;
  request.excluded.add(nodeId);
  request.pinnedNodeId = undefined;
}
export async function unresolved(state: RouteCore, nodeId: string) {
  const cancel = () =>
    state.queue.cancelSeller(
      nodeId,
      new PaidBuyerError(PAID_BUYER_CODES.UNRESOLVED),
    );
  try {
    const blocked = await state.options.unresolved(nodeId);
    if (blocked) cancel();
    return blocked;
  } catch (error) {
    cancel();
    throw error;
  }
}
function onlySeller(state: RouteCore, request: RouteRequest) {
  return (
    request.scope?.nodeId ??
    (state.options.policy.allowPinnedFallback
      ? undefined
      : state.options.pinnedNodeId)
  );
}
export async function onlyUnresolved(state: RouteCore, request: RouteRequest) {
  const nodeId = onlySeller(state, request);
  return nodeId !== undefined && unresolved(state, nodeId);
}
export function stopWaiting(state: RouteCore, request: RouteRequest) {
  if (request.waitingFor) request.pinnedNodeId = state.options.pinnedNodeId;
  request.waitingFor = undefined;
}
export function skipDoubtful(
  state: RouteCore,
  request: RouteRequest,
  nodeId: string,
) {
  if (onlySeller(state, request) === nodeId)
    throw new PaidBuyerError(PAID_BUYER_CODES.UNRESOLVED);
  (request.doubted ??= new Set()).add(nodeId);
  request.excluded.add(nodeId);
  request.resumed = undefined;
  request.pinnedNodeId = undefined;
  request.waitingFor = undefined;
  request.wait?.dispose();
  request.wait = undefined;
  state.queue.release(nodeId, request.owner);
}
async function skipUnresolved(
  state: RouteCore,
  request: RouteRequest,
  nodeId: string,
  wait: () => Promise<void>,
) {
  try {
    await wait();
    return true;
  } catch (error) {
    if (
      !(error instanceof PaidBuyerError) ||
      error.code !== PAID_BUYER_CODES.UNRESOLVED
    )
      throw error;
    skipDoubtful(state, request, nodeId);
    return false;
  }
}
async function requireSettled(
  state: RouteCore,
  nodeId: string,
  signal: AbortSignal,
) {
  if (await bounded(unresolved(state, nodeId), signal))
    throw new PaidBuyerError(PAID_BUYER_CODES.UNRESOLVED);
}
function tellBusy(request: RouteRequest) {
  request.ports.sellerBusy?.(!request.lastRefusal?.unreached);
}
export async function waitForSeller(
  state: RouteCore,
  request: RouteRequest,
  nodeId: string,
  signal: AbortSignal,
  remote = false,
) {
  const wait = (request.wait ??= state.queue.scope(
    signal,
    state.options.policy.queueWaitMs,
  )).signal;
  request.pinnedNodeId = nodeId;
  request.waitingFor = nodeId;
  if (remote) {
    state.queue.release(nodeId, request.owner);
    tellBusy(request);
  }
  return skipUnresolved(state, request, nodeId, async () => {
    await state.queue.acquire(nodeId, request.owner, wait);
    if (remote) await waitForRemoteSeller(wait);
    await requireSettled(state, nodeId, wait);
    wait.throwIfAborted();
  });
}
export function occupied(
  state: RouteCore,
  request: RouteRequest,
  nodeId: string,
) {
  const owner = state.owners.get(nodeId);
  const heldByAnother = owner !== undefined && owner !== request.owner;
  return heldByAnother && !state.options.sharing?.(nodeId);
}
export function leaveGranted(
  state: RouteCore,
  request: RouteRequest,
  keep: string | undefined,
) {
  const { granted, owner } = request;
  if (granted === undefined || granted === keep) return;
  request.granted = undefined;
  state.queue.release(granted, owner);
}
function holdClocks({ options }: RouteCore, request: RouteRequest) {
  const resume = request.ports.hold?.();
  if (!resume) return;
  const now = options.now ?? Date.now;
  const since = now();
  request.clock?.pause();
  return () => {
    const held = now() - since;
    request.startedAt += held;
    if (request.refusedAt !== undefined) request.refusedAt += held;
    request.clock?.refresh();
    resume();
  };
}
export async function idle(
  state: RouteCore,
  request: RouteRequest,
  nodeId: string,
  signal: AbortSignal,
  remote = false,
) {
  leaveGranted(state, request, nodeId);
  if (remote) {
    tellBusy(request);
    limitWait(state, request);
    await waitForRemoteSeller(signal);
  }
  const resume = occupied(state, request, nodeId)
    ? holdClocks(state, request)
    : undefined;
  await state.idlers.idle(nodeId, request.owner, signal).finally(resume);
  request.granted = nodeId;
  const settled = await skipUnresolved(state, request, nodeId, () =>
    requireSettled(state, nodeId, signal),
  );
  if (!settled) return false;
  request.pinnedNodeId = nodeId;
  request.waitingFor = nodeId;
  return true;
}
export function deferLocal(
  state: RouteCore,
  request: RouteRequest,
  nodeId: string,
  reference: TokenPricesV2 | undefined,
  remote = false,
) {
  const reroute = () => fallback(state, request, nodeId, reference);
  if (
    !state.options.noCandidates ||
    state.options.policy.onBusy !== BUYER_BUSY_POLICIES.REROUTE
  ) {
    reroute();
    return false;
  }
  return deferBusy(request, nodeId, reroute, remote);
}

function ownBusySeller(state: RouteCore, request: RouteRequest) {
  if (state.options.policy.onBusy !== BUYER_BUSY_POLICIES.REROUTE) return;
  const [nodeId, ...others] = request.ports.busySellers?.() ?? [];
  if (nodeId === undefined || others.length > 0) return;
  return occupied(state, request, nodeId) ? nodeId : undefined;
}
async function ownTurn(
  state: RouteCore,
  request: RouteRequest,
  nodeId: string,
  signal: AbortSignal,
) {
  const { priceCeilings } = request;
  if (onlySeller(state, request) === undefined)
    request.resumed = { nodeId, priceCeilings, othersCeilings: priceCeilings };
  await idle(state, request, nodeId, signal);
  return true;
}

export async function waitAgain(
  state: RouteCore,
  request: RouteRequest,
  error: unknown,
  signal: AbortSignal,
  checking: AbortSignal,
) {
  const { policy, pinnedNodeId, noCandidates } = state.options;
  const rest = async (told: unknown) =>
    (await request.ports.relist?.(told, checking)) === true;
  if (error instanceof UnsentSellerBusyError) {
    noteRefusal(request, error);
    if (deferAgain(request)) {
      request.refusal = error;
      return true;
    }
    const othersFirst =
      policy.onBusy === BUYER_BUSY_POLICIES.REROUTE &&
      policy.allowPinnedFallback &&
      error.nodeId === pinnedNodeId;
    return !othersFirst && rest(error);
  }
  const deferred = noCandidates?.(error) ? request.deferred?.[0] : undefined;
  if (!deferred) {
    const own = noCandidates?.(error)
      ? ownBusySeller(state, request)
      : undefined;
    if (own !== undefined) return ownTurn(state, request, own, signal);
    const rested = await rest(error);
    if (rested) deferAgain(request);
    return rested;
  }
  checking.throwIfAborted();
  resumeDeferred(request, deferred);
  const { refusal } = request;
  request.refusal = undefined;
  const rested = refusal !== undefined && (await rest(refusal));
  await idle(
    state,
    request,
    deferred.nodeId,
    signal,
    deferred.remote && !rested,
  );
  return true;
}
