import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import type { BatchPoolEntry } from './batch-pool-types';

export function poolFundingPending(row: BatchPoolEntry) {
  if (row.legacy && row.stored?.settled) return false;
  return (
    !row.stored ||
    row.uncertain ||
    row.requestId !== null ||
    row.stored.pending ||
    (row.stored.recoverable &&
      row.stored.snapshot.state !== SESSION_STATES.CLOSED)
  );
}
export function returningSeller(row: BatchPoolEntry) {
  const stored = row.stored;
  return (
    !row.legacy &&
    row.requestId === null &&
    !row.uncertain &&
    stored?.snapshot.state === SESSION_STATES.CLOSED &&
    stored.archivedProof === true &&
    !stored.pending &&
    !stored.recoverable &&
    stored.renewalLimitReached !== true &&
    stored.settledPartial !== true &&
    stored.retiredSellerNodeIds === undefined
  );
}
