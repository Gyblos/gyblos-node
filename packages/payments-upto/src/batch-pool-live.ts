import type { BatchPoolPaths } from '@gyblos/config/home-payments';
import { canonicalJson } from '@gyblos/protocol';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import {
  batchOpeningAbsent,
  openingClaimed,
  unfundedOpening,
} from './batch-opening-proof';
import { poolChild, poolPaths } from './batch-pool-store';
import type { BatchPoolOptions, PoolRow } from './batch-pool-types';
import { initialRecord } from './batch-session-common';
import { emptyPreparation } from './batch-session-opening-release';
import { openBatchStore } from './batch-session-store';
import type { BatchRecord } from './batch-session-types';
import { BATCH_BUYER_CHECKPOINTS } from './constants';

export interface PoolLive {
  unfunded: Set<string>;
  closed: Map<string, { terms: string; refundedAtomic: string }>;
  retired: Map<string, bigint>;
}
export function emptyLive(): PoolLive {
  return { unfunded: new Set(), closed: new Map(), retired: new Map() };
}
export function holdsNoDeposit(record: BatchRecord) {
  return (
    batchOpeningAbsent(record) !== undefined ||
    emptyPreparation(record) ||
    record.released === true
  );
}
export function retiredLockedAtomic(record: BatchRecord) {
  return (record.history ?? []).reduce(
    (total, entry) =>
      entry.retired &&
      !(entry.state === SESSION_STATES.CLOSED && entry.settlement !== null)
        ? total + BigInt(entry.terms.depositAtomic)
        : total,
    0n,
  );
}
export function noteLive(live: PoolLive, record: BatchRecord) {
  const id = record.terms.sellerNodeId;
  if (record.state === SESSION_STATES.CLOSED && record.settlement)
    live.closed.set(id, {
      terms: canonicalJson(record.terms),
      refundedAtomic: record.settlement.refundedAtomic,
    });
  else live.closed.delete(id);
  const retired = retiredLockedAtomic(record);
  if (retired > 0n) live.retired.set(id, retired);
  else live.retired.delete(id);
}
export function forgetLive(live: PoolLive, id: string) {
  live.unfunded.delete(id);
  live.closed.delete(id);
  live.retired.delete(id);
}
export async function markInterruptedOpenings(
  { paths, now }: Pick<BatchPoolOptions, 'paths' | 'now'>,
  rows: PoolRow[],
) {
  for (const row of rows) {
    if (row.legacy || !row.ready || row.requestId === null) continue;
    const record = await poolChild(paths, row);
    if (
      !record.opening ||
      openingClaimed(record) ||
      !unfundedOpening(record) ||
      Object.keys(record.requests).length > 0
    )
      continue;
    const store = await openBatchStore(
      { terms: row.terms, paths: poolPaths(paths, row), now },
      initialRecord(row.terms, now()),
      true,
    );
    try {
      await store.update((state) => {
        state.pending[BATCH_BUYER_CHECKPOINTS.OPENING_SENT] = state.channelId;
      });
    } finally {
      await store.dispose();
    }
  }
}
export async function poolLive(paths: BatchPoolPaths, rows: PoolRow[]) {
  const live = emptyLive();
  for (const row of rows) {
    const record = await poolChild(paths, row);
    if (holdsNoDeposit(record)) live.unfunded.add(row.terms.sellerNodeId);
    noteLive(live, record);
  }
  return live;
}
export function returnedRow(entry: PoolRow, live: PoolLive) {
  const closed = live.closed.get(entry.terms.sellerNodeId);
  return (
    closed !== undefined &&
    closed.terms === canonicalJson(entry.terms) &&
    entry.ready &&
    (entry.legacy || (entry.requestId === null && !entry.uncertain)) &&
    entry.refundedAtomic === closed.refundedAtomic
  );
}
export function liveAtomic(entry: PoolRow, live: PoolLive) {
  const id = entry.terms.sellerNodeId;
  const current =
    live.unfunded.has(id) || returnedRow(entry, live)
      ? 0n
      : BigInt(entry.terms.depositAtomic);
  return current + (live.retired.get(id) ?? 0n);
}
export function budget(
  entries: PoolRow[],
  total: string | undefined,
  live: PoolLive,
) {
  const committed = entries.reduce(
    (sum, entry) => sum + liveAtomic(entry, live),
    0n,
  );
  return {
    committedAtomic: String(committed),
    availableAtomic:
      total === undefined
        ? null
        : String(committed >= BigInt(total) ? 0n : BigInt(total) - committed),
  };
}
export function covers(available: string | null, deposit: string) {
  return available === null || BigInt(available) >= BigInt(deposit);
}
