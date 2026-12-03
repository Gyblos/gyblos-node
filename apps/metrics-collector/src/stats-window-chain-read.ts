import { sql, type SQL } from 'drizzle-orm';

import {
  instructionBuckets,
  payoutBuckets,
  settledBuckets,
  transactionBuckets,
} from './aggregate-chain';
import { CHAIN_INDEX, type CollectorChain } from './constants';
import type { CollectorDatabase } from './d1-client';
import { chainCursor } from './schema';
import type { StatsWindowReader } from './stats-store';
import { bucketOf, type StatsWindow } from './windows';

const field = <T>(name: string) => sql<T>`${sql.identifier(name)}`;
const numeric = (name: string) => field<number>(name).mapWith(Number);
const text = (name: string) => field<string>(name).mapWith(String);

function chainQueries(
  orm: CollectorDatabase,
  window: StatsWindow,
  chain: CollectorChain,
) {
  const bucket = (at: SQL) => bucketOf(at, window.cuts);
  const read = {
    start: Math.max(window.start, CHAIN_INDEX.historyFloorMs),
    end: window.end,
  };
  return [
    orm
      .select({
        bucket: numeric('bucket'),
        transactions: numeric('transactions'),
        opens: numeric('opens'),
        settles: numeric('settles'),
        topUps: numeric('top_ups'),
        settleAndSeals: numeric('settle_and_seals'),
        requestCloses: numeric('request_closes'),
        seals: numeric('seals'),
        distributes: numeric('distributes'),
        reclaims: numeric('reclaims'),
        channels: numeric('channels'),
        payers: numeric('payers'),
        payees: numeric('payees'),
        depositedAtomic: text('deposited'),
      })
      .from(instructionBuckets(read, bucket, chain)),
    orm
      .select({
        bucket: numeric('bucket'),
        undecodable: numeric('undecodable'),
      })
      .from(transactionBuckets(read, bucket)),
    orm
      .select({ bucket: numeric('bucket'), settledAtomic: text('settled') })
      .from(settledBuckets(read, bucket, chain)),
    orm
      .select({
        bucket: numeric('bucket'),
        gyblosFeesAtomic: text('gyblos_fees'),
        programTreasuryAtomic: text('program_treasury'),
        refundedAtomic: text('refunded'),
        paidOutAtomic: text('paid_out'),
      })
      .from(payoutBuckets(read, bucket, chain)),
    orm
      .select({
        backfillDone: chainCursor.backfillDone,
        updatedAt: chainCursor.updatedAt,
      })
      .from(chainCursor)
      .limit(1),
  ] as const;
}

export async function chainWindow(
  orm: CollectorDatabase,
  window: StatsWindow,
  chain: CollectorChain,
): ReturnType<StatsWindowReader['chainWindow']> {
  const [instructions, undecodable, settled, payouts, [cursor]] =
    await orm.batch(chainQueries(orm, window, chain));
  return {
    instructions,
    undecodable,
    settled,
    payouts,
    index: cursor
      ? {
          backfillDone: cursor.backfillDone === 1,
          updatedAt: cursor.updatedAt,
        }
      : null,
  };
}
