import {
  poolFundingPending,
  type BatchPoolEntry,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

export interface PoolRequestSelection {
  nodeId: string;
  requestId?: string;
  activeRequest?(id: string, sellerNodeId: string): boolean;
  opensSeller?(sellerNodeId: string): boolean;
}
export function opensHere(
  row: BatchPoolEntry | undefined,
  selection: PoolRequestSelection,
) {
  const stored = row?.stored;
  return (
    !!stored &&
    row.terms.sellerNodeId === selection.nodeId &&
    row.requestId !== null &&
    row.requestId !== selection.requestId &&
    !stored.pending &&
    stored.snapshot.cumulativeAtomic === '0' &&
    (stored.snapshot.state === SESSION_STATES.OPENING ||
      stored.snapshot.state === SESSION_STATES.OPEN)
  );
}
export function joinsHere(
  row: BatchPoolEntry | undefined,
  selection: PoolRequestSelection,
) {
  const stored = row?.stored;
  if (
    !row?.requestId ||
    !stored?.blockWindow ||
    row.terms.sellerNodeId !== selection.nodeId ||
    stored.snapshot.state !== SESSION_STATES.OPEN ||
    !selection.activeRequest?.(row.requestId, row.terms.sellerNodeId)
  )
    return false;
  if (
    !stored.pending &&
    !stored.recoverable &&
    stored.snapshot.reservedAtomic === '0'
  )
    return true;
  return (
    !!stored.availableBlockSlot &&
    !!stored.liveBlockRequests?.length &&
    stored.liveBlockRequests.every((id) =>
      selection.activeRequest?.(id, row.terms.sellerNodeId),
    )
  );
}
export function blocksPoolRequest(
  row: BatchPoolEntry,
  selection: PoolRequestSelection,
) {
  if (row.terms.sellerNodeId !== selection.nodeId || !poolFundingPending(row))
    return false;
  if (!row.ready && selection.opensSeller?.(row.terms.sellerNodeId))
    return false;
  return (
    !row.requestId ||
    !selection.activeRequest?.(row.requestId, row.terms.sellerNodeId) ||
    (row.requestId !== selection.requestId &&
      !opensHere(row, selection) &&
      !joinsHere(row, selection))
  );
}
