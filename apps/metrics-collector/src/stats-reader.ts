import { COLLECTOR_CHAINS, type CollectorChain } from './constants';
import { createD1Orm, type D1Database } from './d1-client';
import { dayStatsReader } from './stats-read';
import type { StatsReader } from './stats-store';
import { windowReader } from './stats-window-read';

export function statsReader(
  database: D1Database,
  chain: CollectorChain = COLLECTOR_CHAINS.devnet,
): StatsReader {
  const orm = createD1Orm(database);
  return {
    ...dayStatsReader(orm),
    ...windowReader(orm, chain),
    solana: chain,
  };
}
