import { createMetricsCollector } from '@gyblos/metrics-collector/app';
import { COLLECTOR_LIMITERS } from '@gyblos/metrics-collector/constants';
import { statsReader } from '@gyblos/metrics-collector/stats-reader';
import { createD1Storage } from '@gyblos/metrics-collector/storage-d1';

import {
  COLLECTOR_ORIGIN,
  DEVNET_CHAIN,
  fakeLimiter,
} from './metrics-collector';
import type { SqliteD1 } from './metrics-collector-d1';

export const MINUTE = 60_000;

export function windowCollector(database: SqliteD1, now: number) {
  const app = createMetricsCollector({
    chain: DEVNET_CHAIN,
    storage: createD1Storage(database),
    stats: statsReader(database, DEVNET_CHAIN),
    limiters: Object.fromEntries(
      Object.values(COLLECTOR_LIMITERS).map((key) => [key, fakeLimiter()]),
    ),
    now: () => now,
  });
  return async <T>(path: string) => {
    const response = await app.request(`${COLLECTOR_ORIGIN}${path}`);
    return {
      status: response.status,
      cache: response.headers.get('cache-control'),
      body: (await response.json()) as T,
    };
  };
}

export const windowQuery = (
  start: number,
  end: number,
  cuts: readonly number[] = [],
  all = false,
) =>
  `${all ? 'range=all&' : ''}start=${start}&end=${end}${
    cuts.length ? `&cuts=${cuts.join(',')}` : ''
  }`;
