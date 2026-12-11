import type { SnapshotCache } from './selection-cache';

export function settledValues<T>(outcomes: PromiseSettledResult<T>[]) {
  return outcomes.map((outcome) => {
    if (outcome.status === 'rejected') throw outcome.reason;
    return outcome.value;
  });
}

export async function closedInTime(
  dependencies: { snapshots?: SnapshotCache },
  seller: { nodeId: string },
  deadline: AbortSignal,
) {
  return (
    (await dependencies.snapshots?.settled(seller.nodeId, deadline)) !== false
  );
}
