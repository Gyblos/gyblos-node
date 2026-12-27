import {
  and,
  eq,
  gte,
  inArray,
  isNull,
  notExists,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';

import {
  CHAIN_CHANNEL_CLOSED,
  CHAIN_CHANNEL_DISTRIBUTED,
  CHAIN_INSTRUCTIONS,
  type CollectorChain,
} from './constants';
import type { CollectorDatabase } from './d1-client';
import {
  chainChannels,
  chainCursor,
  chainInstructions,
  chainTxs,
} from './schema';
import type { ChainIndexState } from './stats-store';

function payoutsReadTo(orm: CollectorDatabase, chain: CollectorChain) {
  const seal = alias(chainInstructions, 'seal');
  const sealTx = alias(chainTxs, 'seal_tx');
  const lastPayout = orm
    .select({ channel: chainInstructions.channel })
    .from(chainInstructions)
    .innerJoin(chainTxs, eq(chainTxs.signature, chainInstructions.signature))
    .innerJoin(
      seal,
      and(
        eq(seal.channel, chainInstructions.channel),
        inArray(seal.kind, [
          CHAIN_INSTRUCTIONS.SEAL,
          CHAIN_INSTRUCTIONS.SETTLE_AND_SEAL,
        ]),
      ),
    )
    .innerJoin(
      sealTx,
      and(
        eq(sealTx.signature, seal.signature),
        gte(chainTxs.slot, sealTx.slot),
      ),
    )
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
      >`min(coalesce(${chainChannels.readTo}, ${chainChannels.openedAt}))`,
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
          notExists(lastPayout),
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
      payoutsReadTo: sql<
        number | null
      >`case when ${chainCursor.backfillDone} = 1 then min(${chainCursor.readTo}, (${payoutsReadTo(orm, chain)})) end`,
    })
    .from(chainCursor)
    .limit(1);

export const chainIndexState = ([row]: Awaited<
  ReturnType<typeof chainIndexQuery>
>): ChainIndexState | null =>
  row ? { ...row, backfillDone: row.backfillDone === 1 } : null;
