import assert from 'node:assert/strict';
import test from 'node:test';

import { runAggregation } from '@gyblos/metrics-collector/aggregate';
import { createMetricsCollector } from '@gyblos/metrics-collector/app';
import {
  AGGREGATES,
  COLLECTOR_LIMITERS,
} from '@gyblos/metrics-collector/constants';
import { statsReader } from '@gyblos/metrics-collector/stats-reader';
import { createD1Storage } from '@gyblos/metrics-collector/storage-d1';

import { fakeLimiter } from './support/metrics-collector';
import {
  DAY,
  insertReceipt,
  NOW,
} from './support/metrics-collector-aggregates';
import { createCollectorD1 } from './support/metrics-collector-d1';

const ORIGIN = 'https://collector.test';
interface ModelRow {
  modelId: string;
  variant: string | null;
  quantization: string | null;
}
interface Answer {
  error?: string;
  models: ModelRow[];
}

function collector(
  database: ReturnType<typeof createCollectorD1>,
  now: number,
) {
  return createMetricsCollector({
    storage: createD1Storage(database),
    stats: statsReader(database),
    limiters: {
      [COLLECTOR_LIMITERS.IP]: fakeLimiter(),
      [COLLECTOR_LIMITERS.NODE]: fakeLimiter(),
      [COLLECTOR_LIMITERS.GLOBAL]: fakeLimiter(),
      [COLLECTOR_LIMITERS.READ]: fakeLimiter(),
    },
    now: () => now,
  });
}
async function get(app: ReturnType<typeof collector>, path: string) {
  const response = await app.request(`${ORIGIN}${path}`);
  return { status: response.status, body: (await response.json()) as Answer };
}

function crowded(database: ReturnType<typeof createCollectorD1>) {
  for (let index = 0; index < AGGREGATES.maxPublicModels + 5; index += 1)
    for (let repeat = 0; repeat < 3; repeat += 1)
      insertReceipt(database, { model: `popular-${index}` });
  insertReceipt(database, { model: 'rare-model' });
  insertReceipt(database, {
    model: 'rare-model',
    variant: 'fp16',
    paid: true,
    payer: 'payer',
  });
}

void test('an exact model lookup bypasses the public leaderboard cap', async () => {
  const database = createCollectorD1();
  crowded(database);
  await runAggregation(database, NOW);
  const app = collector(database, NOW);
  const leaderboard = await get(app, `/v1/stats/models?from=${DAY}&to=${DAY}`);
  assert.equal(leaderboard.status, 200);
  assert.ok(
    leaderboard.body.models.every((row) => row.modelId !== 'rare-model'),
  );
  const exact = await get(
    app,
    `/v1/stats/models?from=${DAY}&to=${DAY}&model=rare-model`,
  );
  assert.equal(exact.status, 200);
  const base = exact.body.models.filter(
    (row) => row.variant === null && row.quantization === null,
  );
  assert.ok(base.length > 0);
  assert.ok(
    exact.body.models.every(
      (row) => row.variant === null && row.quantization === null,
    ),
  );
  const variant = await get(
    app,
    `/v1/stats/models?from=${DAY}&to=${DAY}&model=rare-model&variant=fp16`,
  );
  assert.equal(variant.status, 200);
  assert.ok(variant.body.models.length > 0);
  assert.ok(
    variant.body.models.every(
      (row) => row.variant === 'fp16' && row.quantization === null,
    ),
  );
  const absent = await get(
    app,
    `/v1/stats/models?from=${DAY}&to=${DAY}&model=never-existed`,
  );
  assert.equal(absent.status, 200);
  assert.equal(absent.body.models.length, 0);
});

void test('malformed exact lookup parameters answer 400', async () => {
  const database = createCollectorD1();
  const app = collector(database, NOW);
  for (const tail of [
    '&model=',
    '&model=a&model=b',
    '&variant=fp16',
    '&quantization=q4',
  ])
    assert.equal(
      (await get(app, `/v1/stats/models?from=${DAY}&to=${DAY}${tail}`)).status,
      400,
    );
});
