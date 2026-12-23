import { BuyerRoutingError } from '@gyblos/core/buyer-routing';
import { BUYER_ROUTING_CODES } from '@gyblos/core/constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';

export interface DeferredSeller {
  nodeId: string;
  priceCeilings: TokenPricesV2;
  othersCeilings: TokenPricesV2;
  remote?: boolean;
}
export interface DeferringRequest {
  excluded: Set<string>;
  priceCeilings: TokenPricesV2;
  deferred?: DeferredSeller[];
  resumed?: DeferredSeller;
  pinnedNodeId?: string;
  waitingFor?: string;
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
    {
      nodeId,
      priceCeilings,
      othersCeilings: request.priceCeilings,
      ...(remote && { remote }),
    },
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
  request.resumed = deferred;
}

export function deferAgain(request: DeferringRequest) {
  const { resumed } = request;
  if (!resumed) return false;
  request.deferred = [
    ...(request.deferred ?? []),
    { ...resumed, remote: true },
  ];
  request.excluded.add(resumed.nodeId);
  request.priceCeilings = resumed.othersCeilings;
  request.resumed = undefined;
  request.pinnedNodeId = undefined;
  request.waitingFor = undefined;
  return true;
}

export function selectionExclusions(
  excluded: ReadonlySet<string>,
  request: DeferringRequest,
) {
  return new Set(
    [...excluded, ...request.excluded].filter(
      (id) => id !== request.resumed?.nodeId,
    ),
  );
}
