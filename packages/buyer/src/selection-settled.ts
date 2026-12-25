import {
  ERROR_DIAGNOSTICS,
  SELLER_FAILURE_PHASES,
  type SellerFailurePhase,
} from './constants';
import type { SnapshotCache } from './selection-cache';
import type { BuyerSelectionConfig } from './selection-config';
import type { SellerFailureCode } from './seller-failures';

export function settledValues<T>(outcomes: PromiseSettledResult<T>[]) {
  return outcomes.map((outcome) => {
    if (outcome.status === 'rejected') throw outcome.reason;
    return outcome.value;
  });
}

export async function unsettled(
  { pinnedNodeId, awaitClosed }: BuyerSelectionConfig,
  dependencies: { snapshots?: SnapshotCache },
  { nodeId }: { nodeId: string },
  deadline: AbortSignal,
  failed: (phase: SellerFailurePhase, code: SellerFailureCode) => void,
) {
  const pinned = nodeId === pinnedNodeId;
  if (!pinned && !awaitClosed) return false;
  if ((await dependencies.snapshots?.settled(nodeId, deadline)) !== false)
    return false;
  if (!pinned) failed(SELLER_FAILURE_PHASES.CONNECT, ERROR_DIAGNOSTICS.TIMEOUT);
  return true;
}
