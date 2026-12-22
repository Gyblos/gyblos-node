import { and, eq, isNull, notExists, notInArray, or, sql } from 'drizzle-orm';

import {
  CHAIN_CHANNEL_CLOSED,
  CHAIN_CHANNEL_DISTRIBUTED,
  CHAIN_INSTRUCTIONS,
  type CollectorChain,
} from './constants';
import type { CollectorDatabase } from './d1-client';
import { chainChannels, chainCursor, chainInstructions } from './schema';
import type { ChainIndexState } from './stats-store';

function payoutsReadTo(orm: CollectorDatabase, chain: CollectorChain) {
  const payout = orm
    .select({ channel: chainInstructions.channel })
    .from(chainInstructions)
    .where(
      and(
        eq(chainInstructions.channel, chainChannels.channel),
        eq(chainInstructions.kind, CHAIN_INSTRUCTIONS.DISTRIBUTE),
      ),
    );
  return orm
    .select({
      at: sql<
        number | null
      >`min(coalesce(${chainChannels.followedAt}, ${chainChannels.openedAt}))`,
    })
    .from(chainChannels)
    .where(
      and(
        eq(chainChannels.following, 1),
        eq(chainChannels.gyblos, 1),
        eq(chainChannels.mint, chain.usdc),
        or(
          isNull(chainChannels.status),
          notInArray(chainChannels.status, [
            CHAIN_CHANNEL_DISTRIBUTED,
            CHAIN_CHANNEL_CLOSED,
          ]),
          notExists(payout),
        ),
      ),
    );
}

export const chainIndexQuery = (
  orm: CollectorDatabase,
  chain: CollectorChain,
) =>
  orm
    .select({
      backfillDone: chainCursor.backfillDone,
      updatedAt: chainCursor.updatedAt,
      payoutsReadTo: sql<number | null>`(${payoutsReadTo(orm, chain)})`,
    })
    .from(chainCursor)
    .limit(1);

export const chainIndexState = ([row]: Awaited<
  ReturnType<typeof chainIndexQuery>
>): ChainIndexState | null =>
  row ? { ...row, backfillDone: row.backfillDone === 1 } : null;
