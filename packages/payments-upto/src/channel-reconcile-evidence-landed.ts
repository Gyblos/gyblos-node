import { openingClaimed, unfundedOpening } from './batch-opening-proof';
import type { BatchPoolEntry } from './batch-pool-types';
import { recordLandedOpening } from './batch-session-common';
import type { BatchStore } from './batch-session-store';
import type { BatchPaths } from './batch-session-types';
import {
  batchSessionObserver,
  type BatchObserverOptions,
} from './channel-reconcile-evidence-observer';

export async function landedOpeningProof(
  store: BatchStore,
  options: Pick<BatchObserverOptions, 'rpcUrl' | 'rpc'> & {
    row: Pick<BatchPoolEntry, 'requestId' | 'uncertain'>;
  },
  paths: BatchPaths,
  signal: AbortSignal,
) {
  const record = store.read();
  if (!record.opening || !openingClaimed(record) || !unfundedOpening(record))
    return false;
  const { rpc, rpcUrl, row } = options;
  const landed = await batchSessionObserver({
    terms: record.terms,
    paths,
    rpcUrl,
    rpc,
  })
    .opening(record.opening, signal)
    .catch(() => false);
  signal.throwIfAborted();
  if (landed && row.requestId === null && !row.uncertain)
    await recordLandedOpening(store);
  return landed;
}
