import type { SellerCandidate } from '@gyblos/core/seller-selection';

import { BUYER_SELECTION, BUYER_SELECTION_CODES } from './constants';
import type {
  BuyerControlClient,
  VerifiedSelectionDependencies,
} from './selection';
import {
  BuyerSelectionError,
  type BuyerSelectionConfig,
} from './selection-config';
import type { RaceState } from './selection-quotes';
import { connectBefore } from './selection-snapshots';

export function aborted(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    if (signal.aborted) reject(signal.reason);
    else
      signal.addEventListener('abort', () => reject(signal.reason), {
        once: true,
      });
  });
}

export function startDials(
  candidates: readonly SellerCandidate[],
  race: RaceState,
  config: BuyerSelectionConfig,
  dependencies: VerifiedSelectionDependencies,
  signal?: AbortSignal,
) {
  const deadline = AbortSignal.any([
    AbortSignal.timeout(dependencies.snapshotMs ?? BUYER_SELECTION.snapshotMs),
    ...(signal ? [signal] : []),
  ]);
  for (const candidate of candidates) {
    if (
      !race.recalled.has(candidate.nodeId) ||
      race.clients.has(candidate.nodeId)
    )
      continue;
    const dial = openCandidate(
      candidate,
      race,
      config,
      dependencies,
      deadline,
      signal,
    );
    race.dials.set(candidate.nodeId, dial);
    void dial.catch(() => undefined);
  }
}

export function openCandidate(
  candidate: SellerCandidate,
  race: RaceState,
  config: BuyerSelectionConfig,
  dependencies: VerifiedSelectionDependencies,
  deadline: AbortSignal,
  signal?: AbortSignal,
): Promise<BuyerControlClient> {
  const seller = config.sellers.find(
    (item) =>
      item.nodeId === candidate.nodeId && item.owner === candidate.owner,
  );
  if (!seller) throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
  deadline.throwIfAborted();
  return connectBefore(
    dependencies.connect(seller),
    deadline,
    race.settling,
    signal,
    (work) => dependencies.snapshots?.retire(candidate.nodeId, work),
  );
}

export function closeUnclaimed(
  race: RaceState,
  dependencies: VerifiedSelectionDependencies,
) {
  for (const [nodeId, dial] of race.dials) {
    if (race.clients.has(nodeId)) continue;
    const closing = dial.then(
      (late: BuyerControlClient) => late.close().catch(() => undefined),
      () => undefined,
    );
    race.settling.push(closing);
    dependencies.snapshots?.retire(nodeId, closing);
  }
  race.dials.clear();
}
