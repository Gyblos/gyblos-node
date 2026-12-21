import type { SellerCandidate } from '@gyblos/core/seller-selection';

import { BUYER_SELECTION, BUYER_SELECTION_CODES } from './constants';
import { QuoteTimeout } from './offer-race';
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
  return () => closeUnusedDials(race);
}

function closeUnusedDials(race: RaceState) {
  for (const dial of race.dials.values())
    race.settling.push(
      dial.then(
        (client) => client.close().catch(() => undefined),
        () => undefined,
      ),
    );
  race.dials.clear();
}

export async function openCandidate(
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
  try {
    deadline.throwIfAborted();
    return await connectBefore(
      dependencies.connect(seller),
      deadline,
      race.settling,
      signal,
      (work) => dependencies.snapshots?.retire(candidate.nodeId, work),
    );
  } catch (error) {
    if (deadline.aborted && error === deadline.reason) throw new QuoteTimeout();
    throw error;
  }
}
