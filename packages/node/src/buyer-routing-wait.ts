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

import { bounded } from './buyer-operation';
import { PaidBuyerError } from './buyer-paid-error';
import {
  waitForRemoteSeller,
  type BuyerWaitScope,
  type createBuyerQueue,
} from './buyer-routing-queue';
import type { BuyerRouteSelection } from './buyer-routing-reference';
import { PAID_BUYER_CODES } from './constants';

export interface RouteCore {
  options: {
    policy: BuyerRoutingPolicy;
    pinnedNodeId?: string;
    unresolved(): Promise<boolean>;
  };
  owners: Map<string, symbol>;
  queue: ReturnType<typeof createBuyerQueue>;
}
export interface RouteRequest extends BuyerRouteSelection {
  ports: { sellerWait?(waiting: boolean): void };
  excluded: Set<string>;
  owner: symbol;
  wait?: BuyerWaitScope;
  kind?: OfferPricingKind;
}

export function busy(): never {
  throw new BuyerRoutingError(BUYER_ROUTING_CODES.BUSY);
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
export async function unresolved(state: RouteCore) {
  try {
    const blocked = await state.options.unresolved();
    if (blocked)
      state.queue.cancel(new PaidBuyerError(PAID_BUYER_CODES.UNRESOLVED));
    return blocked;
  } catch (error) {
    state.queue.cancel(new PaidBuyerError(PAID_BUYER_CODES.UNRESOLVED));
    throw error;
  }
}
export async function waitForSeller(
  state: RouteCore,
  request: RouteRequest,
  nodeId: string,
  signal: AbortSignal,
  remote = false,
) {
  request.wait ??= state.queue.scope(signal, state.options.policy.queueWaitMs);
  request.pinnedNodeId = nodeId;
  request.waitingFor = nodeId;
  if (remote) state.queue.release(nodeId, request.owner);
  const observe =
    request.kind === undefined ? request.ports.sellerWait : undefined;
  observe?.(true);
  try {
    await state.queue.acquire(nodeId, request.owner, request.wait.signal);
    if (remote) await waitForRemoteSeller(request.wait.signal);
    if (await bounded(unresolved(state), request.wait.signal))
      throw new PaidBuyerError(PAID_BUYER_CODES.UNRESOLVED);
    request.wait.signal.throwIfAborted();
  } finally {
    observe?.(false);
  }
}
export function occupied(
  state: RouteCore,
  request: RouteRequest,
  nodeId: string,
) {
  const owner = state.owners.get(nodeId);
  return owner !== undefined && owner !== request.owner;
}
