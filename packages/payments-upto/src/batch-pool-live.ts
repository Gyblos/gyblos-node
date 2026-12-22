import type { BatchPoolPaths } from '@gyblos/config/home-payments';
import { canonicalJson } from '@gyblos/protocol';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { batchOpeningAbsent } from './batch-opening-proof';
import { poolChild } from './batch-pool-store';
import type { PoolRow } from './batch-pool-types';
import { emptyPreparation } from './batch-session-opening-release';
import type { BatchRecord } from './batch-session-types';

export interface PoolLive {
  unfunded: Set<string>;
  closed: Map<string, { terms: string; refundedAtomic: string }>;
  retired: Map<string, bigint>;
  refusedOpenings: Set<string>;
}
export function emptyLive(): PoolLive {
  return {
    unfunded: new Set(),
    closed: new Map(),
    retired: new Map(),
    refusedOpenings: new Set(),
  };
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
