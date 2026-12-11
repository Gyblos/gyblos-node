import { BuyerRoutingError } from '@gyblos/core/buyer-routing';
import { BUYER_ROUTING_CODES } from '@gyblos/core/constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';

export interface DeferredSeller {
  nodeId: string;
  priceCeilings: TokenPricesV2;
  remote?: boolean;
}
export interface DeferringRequest {
  excluded: Set<string>;
  priceCeilings: TokenPricesV2;
  deferred?: DeferredSeller[];
  retrying?: string;
}

export function deferBusy(
  request: DeferringRequest,
  nodeId: string,
  reroute: () => void,
  remote = false,
) {
  const priceCeilings = request.priceCeilings;
  try {
    reroute();
  } catch (error) {
    if (
      error instanceof BuyerRoutingError &&
      error.code === BUYER_ROUTING_CODES.BUSY
    )
      return true;
    throw error;
  }
  request.deferred = [
    ...(request.deferred ?? []).filter((entry) => entry.nodeId !== nodeId),
    { nodeId, priceCeilings, ...(remote && { remote }) },
  ];
  return false;
}

export function resumeDeferred(
  request: DeferringRequest,
  deferred: DeferredSeller,
) {
  request.deferred = request.deferred?.filter((entry) => entry !== deferred);
  request.excluded.delete(deferred.nodeId);
  request.priceCeilings = deferred.priceCeilings;
  request.retrying = deferred.nodeId;
}

export function selectionExclusions(
  excluded: ReadonlySet<string>,
  request: DeferringRequest,
) {
  return new Set(
    [...excluded, ...request.excluded].filter((id) => id !== request.retrying),
  );
}
