// Owns the shape of the collector's chain stats (GET /v1/stats/chain, gyblos-node
// docs/metrics-collector.md) and their summary: what the payment-channels program carried per day, and
// the full detail of channels that claim Gyblos traffic. Checked at the boundary; amounts stay exact
// as bigint. Pure, no I/O.
import { UNITS, WINDOW } from './constants';
import {
  flag,
  integerText,
  list,
  nullable,
  num,
  record,
  text,
  type JsonRecord,
} from './validate';

export interface ChainSection {
  transactions: number;
  opens: number;
  settles: number;
  distributes: number;
  reclaims: number;
  channels: number;
  payers: number;
  payees: number;
  deposited: bigint;
  settled: bigint;
  gyblosFees: bigint;
  programTreasury: bigint;
  refunded: bigint;
  paidOut: bigint;
}
export interface ChainDay {
  day: string;
  start: number;
  end: number;
  // Channels that claim Gyblos traffic (a self-declared label).
  gyblos: ChainSection | null;
}
export interface ChainSnapshot {
  aggregatedAt: number | null;
  // Whether the program's history is fully read; null before the index ever ran.
  backfillDone: boolean | null;
  indexedAt?: number | null;
  historyFloorMs?: number | null;
  days: ChainDay[];
  error: string | null;
}

const amount = (usdc: JsonRecord, key: string) =>
  BigInt(integerText(usdc[key], `chain.usdc.${key}`));
function parseSection(value: unknown): ChainSection {
  const section = record(value, 'chain.gyblosClaimed');
  const kinds = record(section.instructions, 'chain.instructions');
  const usdc = record(section.usdc, 'chain.usdc');
  const kind = (key: string) => num(kinds[key], `chain.instructions.${key}`);
  return {
    transactions: num(section.transactions, 'chain.transactions'),
    opens: kind('open'),
    settles: kind('settle') + kind('settleAndSeal'),
    distributes: kind('distribute'),
    reclaims: kind('reclaim'),
    channels: num(section.channels, 'chain.channels'),
    payers: num(section.payers, 'chain.payers'),
    payees: num(section.payees, 'chain.payees'),
    deposited: amount(usdc, 'depositedAtomic'),
    settled: amount(usdc, 'settledAtomic'),
    gyblosFees: amount(usdc, 'gyblosFeesAtomic'),
    programTreasury: amount(usdc, 'programTreasuryAtomic'),
    refunded: amount(usdc, 'refundedAtomic'),
    paidOut: amount(usdc, 'paidOutAtomic'),
  };
}

export function parseChainStats(
  value: unknown,
  buckets: readonly JsonRecord[],
  days: readonly { day: string }[],
): Omit<ChainSnapshot, 'error'> {
  const body = record(value, 'chain');
  const index = nullable(body.index, (present) =>
    record(present, 'chain.index'),
  );
  return {
    aggregatedAt: nullable(body.aggregatedAt, (present) =>
      num(present, 'chain.aggregatedAt'),
    ),
    historyFloorMs:
      typeof index?.historyFloorMs === 'number' &&
      Number.isSafeInteger(index.historyFloorMs) &&
      index.historyFloorMs >= 0
        ? index.historyFloorMs
        : null,
    indexedAt: index
      ? nullable(index.updatedAt, (value) =>
          num(value, 'chain.index.updatedAt'),
        )
      : null,
    backfillDone: index
      ? flag(index.backfillDone, 'chain.index.backfillDone')
      : null,
    days: buckets.map((bucket, position) => ({
      day: days[position]!.day,
      start: num(bucket.start, 'chain.bucket.start'),
      end: num(bucket.end, 'chain.bucket.end'),
      gyblos: nullable(bucket.gyblosClaimed, parseSection),
    })),
  };
}

export interface ChainSummary {
  totals: ChainSection;
  // Gyblos fees over what the payouts carried (fees plus paid to sellers); null without payouts.
  feeShare: number | null;
  // Days with Gyblos activity, oldest first.
  days: (ChainDay & { gyblos: ChainSection })[];
}

const empty = (): ChainSection => ({
  transactions: 0,
  opens: 0,
  settles: 0,
  distributes: 0,
  reclaims: 0,
  channels: 0,
  payers: 0,
  payees: 0,
  deposited: 0n,
  settled: 0n,
  gyblosFees: 0n,
  programTreasury: 0n,
  refunded: 0n,
  paidOut: 0n,
});

export function summarizeChain(snapshot: ChainSnapshot): ChainSummary {
  const totals = empty();
  const days: ChainSummary['days'] = [];
  for (const day of snapshot.days) {
    const gyblos = day.gyblos;
    if (!gyblos) continue;
    days.push({ ...day, gyblos });
    for (const key of [
      'transactions',
      'opens',
      'settles',
      'distributes',
      'reclaims',
    ] as const)
      totals[key] += gyblos[key];
    for (const key of ['channels', 'payers', 'payees'] as const)
      totals[key] = Math.max(totals[key], gyblos[key]);
    for (const key of [
      'deposited',
      'settled',
      'gyblosFees',
      'programTreasury',
      'refunded',
      'paidOut',
    ] as const)
      totals[key] += gyblos[key];
  }
  const charged = totals.gyblosFees + totals.paidOut;
  return {
    totals,
    feeShare: charged
      ? Number((totals.gyblosFees * BigInt(UNITS.ratioScale)) / charged) /
        UNITS.ratioScale
      : null,
    days,
  };
}

function indexedDay(chain: ChainSnapshot, row: ChainDay | undefined) {
  if (!row || chain.error || chain.backfillDone !== true) return false;
  const readAt = chain.aggregatedAt ?? row.end;
  const needed = row.end > readAt ? readAt - WINDOW.indexLagMs : row.end;
  return (
    chain.historyFloorMs != null &&
    row.start >= chain.historyFloorMs &&
    chain.indexedAt != null &&
    chain.indexedAt >= needed
  );
}

export function dailySettled(
  snapshot: ChainSnapshot,
  dates = snapshot.days.map((row) => row.day),
) {
  const rows = new Map(snapshot.days.map((row) => [row.day, row]));
  return dates.map((day) => {
    const row = rows.get(day);
    const covered = indexedDay(snapshot, row);
    return {
      day,
      settled: row?.gyblos?.settled ?? (covered ? 0n : null),
      settles: row?.gyblos?.settles ?? (covered ? 0 : null),
    };
  });
}

export const chainHistoryNote = (backfillDone: boolean | null) =>
  backfillDone === null
    ? 'chain index starting'
    : backfillDone
      ? null
      : 'reading chain history';

export function dailyPayouts(dates: string[], chain: ChainSnapshot) {
  const rows = new Map(chain.days.map((day) => [day.day, day]));
  const covered = (date: string) => indexedDay(chain, rows.get(date));
  const points = dates.map((date) => {
    const row = rows.get(date);
    if (!row || chain.error) return null;
    return row.gyblos?.paidOut ?? (covered(date) ? 0n : null);
  });
  const observed = points.filter((amount) => amount !== null);
  const complete = dates.every(covered) && observed.length === dates.length;
  return {
    points,
    total: observed.length
      ? observed.reduce((sum, amount) => sum + amount, 0n)
      : null,
    complete,
  };
}

export interface ProgramDay {
  day: string;
  program: { transactions: number; failed: number } | null;
}
export function parseProgramDays(value: unknown): ProgramDay[] {
  return list(record(value, 'chain').days, 'chain.days').map((entry) => {
    const day = record(entry, 'chain.day');
    return {
      day: text(day.day, 'chain.day.day'),
      program: nullable(day.program, (present) => {
        const program = record(present, 'chain.program');
        return {
          transactions: num(program.transactions, 'chain.program.transactions'),
          failed: num(program.failed, 'chain.program.failed'),
        };
      }),
    };
  });
}
