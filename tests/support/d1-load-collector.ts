import {
  runAggregation,
  type AggregationResult,
} from '@gyblos/metrics-collector/aggregate';
import { AGGREGATES, WINDOWS } from '@gyblos/metrics-collector/constants';

import { D1_LOAD_LABELS, measureD1Step, type D1LoadRow } from './d1-load-log';
import {
  DAY_START,
  HOUR,
  insertReceipt,
  NOW,
  SELLER_B,
} from './metrics-collector-aggregates';
import { createCollectorD1 } from './metrics-collector-d1';
import { windowCollector, windowQuery } from './metrics-collector-windows';

const RECEIPTS_PER_DAY = 3;

export function completedAggregation(result: AggregationResult, days: number) {
  if (
    result.days.length !== days ||
    result.failed.length ||
    result.more ||
    result.scanFailed ||
    result.chain.failed.length ||
    result.chain.more ||
    result.chain.scanFailed
  )
    throw new Error('incomplete aggregation run');
}

function seeded(days: number) {
  const database = createCollectorD1();
  for (let day = 0; day < days; day++)
    for (let receipt = 0; receipt < RECEIPTS_PER_DAY; receipt++)
      insertReceipt(database, {
        seller: receipt % 2 ? SELLER_B : undefined,
        receivedAt: DAY_START - day * AGGREGATES.dayMs + (receipt + 1) * HOUR,
      });
  return database;
}

function aggregation(label: D1LoadRow['label'], days: number) {
  const database = seeded(days);
  return measureD1Step(label, database, async () =>
    completedAggregation(await runAggregation(database, NOW), days),
  );
}

async function windowRead(
  label: D1LoadRow['label'],
  resource: string,
  buckets: number,
  all = false,
) {
  const database = seeded(AGGREGATES.maxDaysPerRun);
  await runAggregation(database, NOW);
  const start = NOW - buckets * AGGREGATES.dayMs;
  const cuts = Array.from(
    { length: buckets - 1 },
    (_, index) => start + (index + 1) * AGGREGATES.dayMs,
  );
  const get = windowCollector(database, NOW);
  return measureD1Step(label, database, async () => {
    const answer = await get(
      `/v1/stats/${resource}?${windowQuery(start, NOW, cuts, all)}`,
    );
    if (answer.status !== 200) throw new Error('window read failed');
  });
}

export async function collectorLoad(): Promise<D1LoadRow[]> {
  return [
    await aggregation(D1_LOAD_LABELS.AGG_DAY_1, 1),
    await aggregation(D1_LOAD_LABELS.AGG_DAYS_31, AGGREGATES.maxDaysPerRun),
    await windowRead(D1_LOAD_LABELS.WINDOW_NETWORK_30, 'network', 30),
    await windowRead(
      D1_LOAD_LABELS.WINDOW_NETWORK_ALL,
      'network',
      WINDOWS.maxBuckets,
      true,
    ),
    await windowRead(D1_LOAD_LABELS.WINDOW_CHAIN_30, 'chain', 30),
  ];
}
