import type { CollectorChain } from './constants';
import { createD1Orm, type D1Database } from './d1-client';
import { dayStatsReader } from './stats-read';
import type { StatsReader } from './stats-store';
import { windowReader } from './stats-window-read';

export function statsReader(
  database: D1Database,
  chain: CollectorChain,
): StatsReader {
  const orm = createD1Orm(database);
  return {
    ...dayStatsReader(orm, chain),
    ...windowReader(orm, chain),
    solana: chain,
  };
}
