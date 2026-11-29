// Owns the public chain stats use case: GET /v1/stats/chain turns the daily chain rows into what the
// payment-channels program did per day: for the whole program, only its transaction counts (from the
// signature list; its traffic is not read); for channels that claim Gyblos traffic (a claim anyone can
// make), the full detail. Settled USDC and fees come only from here, never from receipts.
import { CHANNEL_PROGRAM, DEVNET, DEVNET_USDC } from '@gyblos/config/network';

import {
  AGGREGATES,
  ATOMIC_ZERO,
  CHAIN_AGGREGATE_SCOPES,
  CHAIN_INDEX,
} from './constants';
import { daysOf, type DayRange } from './days';
import { envelope, fromRow, groupBy, type StatsEnvelope } from './stats';
import type { ChainDayRow, ChainIndexState, StatsReader } from './stats-store';
import { windowBounds, type WindowEnvelope } from './stats-window';
import { bucketsOf, type Bucket, type StatsWindow } from './windows';

export interface ChainSection {
  // Successful transactions with at least one instruction in scope.
  transactions: number;
  instructions: {
    open: number;
    settle: number;
    topUp: number;
    settleAndSeal: number;
    requestClose: number;
    seal: number;
    distribute: number;
    reclaim: number;
  };
  channels: number;
  payers: number;
  payees: number;
  // USDC atomic units as decimal text, devnet USDC channels only.
  usdc: {
    depositedAtomic: string;
    settledAtomic: string;
    gyblosFeesAtomic: string;
    programTreasuryAtomic: string;
    refundedAtomic: string;
    paidOutAtomic: string;
  };
}
export interface ChainDay {
  day: string;
  // The whole program, anyone's traffic: transactions listed (successful and failed) and failed ones.
  // Null when the program had no activity that day (or history before the floor).
  program: { transactions: number; failed: number } | null;
  // Channels that claim Gyblos traffic: a self-declared label anyone can set, not verified traffic.
  // `undecodable`: read transactions with a program instruction the decoder could not read.
  // Null when no such channel had activity that day.
  gyblosClaimed: (ChainSection & { undecodable: number }) | null;
}
export interface ChainStats extends StatsEnvelope {
  network: string;
  programId: string;
  mint: string;
  index: (ChainIndexState & { historyFloorMs: number }) | null;
  days: ChainDay[];
}

export interface ChainBucket extends Bucket {
  gyblosClaimed: (ChainSection & { undecodable: number }) | null;
}
export interface ChainWindowStats extends WindowEnvelope {
  network: string;
  programId: string;
  mint: string;
  index: (ChainIndexState & { historyFloorMs: number }) | null;
  buckets: ChainBucket[];
}

type SectionRow = Omit<
  ChainDayRow,
  'day' | 'scope' | 'failed' | 'undecodable' | 'formulaVersion' | 'aggregatedAt'
>;
function section(row: SectionRow): ChainSection {
  return {
    transactions: row.transactions,
    instructions: {
      open: row.opens,
      settle: row.settles,
      topUp: row.topUps,
      settleAndSeal: row.settleAndSeals,
      requestClose: row.requestCloses,
      seal: row.seals,
      distribute: row.distributes,
      reclaim: row.reclaims,
    },
    channels: row.channels,
    payers: row.payers,
    payees: row.payees,
    usdc: {
      depositedAtomic: row.depositedAtomic,
      settledAtomic: row.settledAtomic,
      gyblosFeesAtomic: row.gyblosFeesAtomic,
      programTreasuryAtomic: row.programTreasuryAtomic,
      refundedAtomic: row.refundedAtomic,
      paidOutAtomic: row.paidOutAtomic,
    },
  };
}

export async function chainStats(
  reader: StatsReader,
  range: DayRange,
): Promise<ChainStats> {
  const { days, index } = await reader.chain(range);
  const byDay = groupBy(days, (row) => row.day);
  return {
    ...envelope(range, days.map(fromRow)),
    network: DEVNET,
    programId: CHANNEL_PROGRAM,
    mint: DEVNET_USDC,
    index: index && { ...index, historyFloorMs: CHAIN_INDEX.historyFloorMs },
    days: daysOf(range).map((day): ChainDay => {
      const rows = byDay.get(day) ?? [];
      const program = rows.find(
        (row) => row.scope === CHAIN_AGGREGATE_SCOPES.PROGRAM,
      );
      const gyblos = rows.find(
        (row) => row.scope === CHAIN_AGGREGATE_SCOPES.GYBLOS,
      );
      return {
        day,
        program: program
          ? { transactions: program.transactions, failed: program.failed }
          : null,
        gyblosClaimed: gyblos
          ? { ...section(gyblos), undecodable: gyblos.undecodable }
          : null,
      };
    }),
  };
}

const emptySection: SectionRow = {
  transactions: 0,
  opens: 0,
  settles: 0,
  topUps: 0,
  settleAndSeals: 0,
  requestCloses: 0,
  seals: 0,
  distributes: 0,
  reclaims: 0,
  channels: 0,
  payers: 0,
  payees: 0,
  depositedAtomic: ATOMIC_ZERO,
  settledAtomic: ATOMIC_ZERO,
  gyblosFeesAtomic: ATOMIC_ZERO,
  programTreasuryAtomic: ATOMIC_ZERO,
  refundedAtomic: ATOMIC_ZERO,
  paidOutAtomic: ATOMIC_ZERO,
};

export async function chainWindowStats(
  reader: StatsReader,
  window: StatsWindow,
  now: number,
): Promise<ChainWindowStats> {
  const rows = await reader.chainWindow(window);
  const at = <T extends { bucket: number }>(list: readonly T[]) =>
    new Map(list.map((row) => [row.bucket, row]));
  const instructions = at(rows.instructions);
  const undecodable = at(rows.undecodable);
  const settled = at(rows.settled);
  const payouts = at(rows.payouts);
  return {
    ...windowBounds(window),
    formulaVersion: AGGREGATES.formulaVersion,
    aggregatedAt: now,
    network: DEVNET,
    programId: CHANNEL_PROGRAM,
    mint: DEVNET_USDC,
    index: rows.index && {
      ...rows.index,
      historyFloorMs: CHAIN_INDEX.historyFloorMs,
    },
    buckets: bucketsOf(window).map((bucket, index): ChainBucket => {
      const unread = undecodable.get(index)?.undecodable ?? 0;
      const row: SectionRow = {
        ...emptySection,
        ...instructions.get(index),
        ...settled.get(index),
        ...payouts.get(index),
      };
      return {
        ...bucket,
        gyblosClaimed:
          row.transactions + unread > 0
            ? { ...section(row), undecodable: unread }
            : null,
      };
    }),
  };
}
