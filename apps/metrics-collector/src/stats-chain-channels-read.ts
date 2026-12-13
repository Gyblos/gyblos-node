import { and, count, desc, eq, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';

import { col, from, kinds } from './aggregate-chain-sql';
import type { CollectorChain } from './constants';
import { createD1Orm, type D1Database } from './d1-client';
import { chainChannels, chainInstructions, chainTxs } from './schema';
import type {
  ChainChannelQuery,
  ChainChannelReader,
  ChainChannelRow,
} from './stats-chain-channels';
import { CHAIN_CHANNEL_LIST } from './stats-chain-channels-constants';

const ins = chainInstructions;
const own = col('page', chainChannels.channel);
const onChannel = (name: string) => sql`${col(name, ins.channel)} = ${own}`;

const deposit = sql`(select coalesce(sum(cast(${col('d', ins.amountAtomic)} as integer)), 0) from ${from(ins, 'd')}
  where ${onChannel('d')} and ${col('d', ins.kind)} in ${kinds(CHAIN_CHANNEL_LIST.depositing)})`;
const spent = sql`(select coalesce(max(min(cast(${col('s', ins.cumulativeAtomic)} as integer), ${deposit})), 0) from ${from(ins, 's')}
  where ${onChannel('s')} and ${col('s', ins.kind)} in ${kinds(CHAIN_CHANNEL_LIST.settling)} and ${col('s', ins.cumulativeAtomic)} is not null)`;
const requested = sql<number>`exists (select 1 from ${from(ins, 'r')}
  where ${onChannel('r')} and ${col('r', ins.kind)} in ${kinds(CHAIN_CHANNEL_LIST.requesting)})`;
const firstSeal = (value: SQL) =>
  sql`(select ${value} from ${from(ins, 'e')} join ${from(chainTxs, 't')} on ${col('t', chainTxs.signature)} = ${col('e', ins.signature)}
  where ${onChannel('e')} and ${col('e', ins.kind)} in ${kinds(CHAIN_CHANNEL_LIST.sealing)}
  order by ${col('t', chainTxs.slot)}, ${col('e', ins.signature)}, ${col('e', ins.instructionIndex)} limit 1)`;

export function chainChannelReader(
  database: D1Database,
  chain: CollectorChain,
): ChainChannelReader {
  const orm = createD1Orm(database);
  const listed = alias(chainChannels, 'c');
  const owned = (payer: string) =>
    and(
      eq(listed.payer, payer),
      eq(listed.gyblos, 1),
      eq(listed.mint, chain.usdc),
    );
  async function channels({ payer, limit, page }: ChainChannelQuery) {
    const selected = orm
      .select({
        channel: listed.channel,
        payee: listed.payee,
        recipientsJson: listed.recipientsJson,
        openedAt: listed.openedAt,
      })
      .from(listed)
      .where(owned(payer))
      .orderBy(desc(listed.openedAt), desc(listed.channel))
      .limit(limit)
      .offset((page - 1) * limit)
      .as('page');
    const [counts, rows] = await orm.batch([
      orm.select({ total: count() }).from(listed).where(owned(payer)),
      orm
        .select({
          channel: sql<string>`${own}`,
          payee: sql<string | null>`${col('page', chainChannels.payee)}`,
          recipientsJson: sql<
            string | null
          >`${col('page', chainChannels.recipientsJson)}`,
          openedAt: sql<number | null>`${col('page', chainChannels.openedAt)}`,
          depositAtomic: sql<string>`cast(${deposit} as text)`,
          spentAtomic: sql<string>`cast(${spent} as text)`,
          requested,
          closedAt: sql<
            number | null
          >`${firstSeal(col('t', chainTxs.blockTime))}`,
          closeKind: sql<
            ChainChannelRow['closeKind']
          >`${firstSeal(col('e', ins.kind))}`,
          closeSignature: sql<
            string | null
          >`${firstSeal(col('e', ins.signature))}`,
        })
        .from(selected)
        .orderBy(
          sql`${col('page', chainChannels.openedAt)} desc`,
          sql`${own} desc`,
        ),
    ]);
    return { total: counts[0]?.total ?? 0, rows };
  }
  return { solana: chain, channels };
}
