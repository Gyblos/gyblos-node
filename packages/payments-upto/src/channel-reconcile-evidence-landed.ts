import { setTimeout as delay } from 'node:timers/promises';

import { UPTO_CHANNEL_ACCOUNT, UPTO_COMMITMENT } from 'x402-upto-metered';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';

import { openingClaimed, unfundedOpening } from './batch-opening-proof';
import type { BatchPoolEntry } from './batch-pool-types';
import { recordLandedOpening } from './batch-session-common';
import { readBatchRecord } from './batch-session-state';
import type { BatchStore } from './batch-session-store';
import type { BatchPaths, BatchRecord } from './batch-session-types';
import {
  batchSessionObserver,
  channel,
  observerState,
  type BatchObserverOptions,
} from './channel-reconcile-evidence-observer';
import { evidenceReader } from './channel-reconcile-evidence-reader';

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

export async function settlementLanded(
  options: BatchObserverOptions,
  record: BatchRecord,
  signal?: AbortSignal,
) {
  const state = observerState(options);
  const reader = evidenceReader(state.rpc, signal);
  const found = await channel(state, {
    record,
    tip: await reader.history.tip(),
    reader: {
      ...reader,
      account: (id, slot) => reader.account(id, slot, UPTO_COMMITMENT),
    },
  });
  return !found || found.status === UPTO_CHANNEL_ACCOUNT.statuses.DISTRIBUTED;
}

export async function storedSettlementLanded(
  options: Omit<BatchObserverOptions, 'terms'>,
  signal: AbortSignal,
) {
  const record = await readBatchRecord(options.paths);
  if (!record?.opening) return false;
  return settlementLanded({ ...options, terms: record.terms }, record, signal);
}

export async function untilFinal<T>(
  read: (window: AbortSignal) => Promise<T | undefined>,
  signal?: AbortSignal,
  windowMs: number = BATCH_SESSION_DEFAULTS.maxOpeningConfirmMs,
): Promise<T | undefined> {
  const window = AbortSignal.any([
    AbortSignal.timeout(windowMs),
    ...(signal ? [signal] : []),
  ]);
  let waitMs: number = BATCH_SESSION_DEFAULTS.openingConfirmFirstPollMs;
  while (!window.aborted) {
    const found = await read(window);
    if (found !== undefined) return found;
    await delay(waitMs, undefined, { signal: window }).catch(() => undefined);
    waitMs = Math.min(waitMs * 2, BATCH_SESSION_DEFAULTS.openingConfirmPollMs);
  }
  signal?.throwIfAborted();
  return undefined;
}
