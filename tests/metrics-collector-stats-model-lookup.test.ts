import assert from 'node:assert/strict';
import test from 'node:test';

import { runAggregation } from '@gyblos/metrics-collector/aggregate';
import { AGGREGATES } from '@gyblos/metrics-collector/constants';

import { DEVNET_CHAIN } from './support/metrics-collector';
import {
  DAY,
  insertReceipt,
  NOW,
} from './support/metrics-collector-aggregates';
import { createCollectorD1 } from './support/metrics-collector-d1';
import { windowCollector } from './support/metrics-collector-windows';

interface ModelRow {
  modelId: string;
  variant: string | null;
  quantization: string | null;
}
interface Answer {
  error?: string;
  models: ModelRow[];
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
  insertReceipt(database, {
    model: 'rare-model',
    variant: 'fp16',
    quantization: 'q4',
  });
  insertReceipt(database, {
    model: 'rare-model',
    quantization: 'q4_k_m',
  });
}

void test('an exact model lookup bypasses the public leaderboard cap', async () => {
  const database = createCollectorD1();
  crowded(database);
  await runAggregation(database, NOW, DEVNET_CHAIN);
  const get = windowCollector(database, NOW);
  const leaderboard = await get<Answer>(
    `/v1/stats/models?from=${DAY}&to=${DAY}`,
  );
  assert.equal(leaderboard.status, 200);
  assert.ok(
    leaderboard.body.models.every((row) => row.modelId !== 'rare-model'),
  );
  const exact = await get<Answer>(
    `/v1/stats/models?from=${DAY}&to=${DAY}&model=rare-model`,
  );
  assert.equal(exact.status, 200);
  assert.ok(exact.body.models.length > 0);
  assert.ok(
    exact.body.models.every(
      (row) => row.variant === null && row.quantization === null,
    ),
  );
  const variant = await get<Answer>(
    `/v1/stats/models?from=${DAY}&to=${DAY}&model=rare-model&variant=fp16`,
  );
  assert.equal(variant.status, 200);
  assert.ok(variant.body.models.length > 0);
  assert.ok(
    variant.body.models.every(
      (row) => row.variant === 'fp16' && row.quantization === null,
    ),
  );
  const quantized = await get<Answer>(
    `/v1/stats/models?from=${DAY}&to=${DAY}&model=rare-model&variant=fp16&quantization=q4`,
  );
  assert.equal(quantized.status, 200);
  assert.ok(quantized.body.models.length > 0);
  assert.ok(
    quantized.body.models.every(
      (row) => row.variant === 'fp16' && row.quantization === 'q4',
    ),
  );
  const quantizationOnly = await get<Answer>(
    `/v1/stats/models?from=${DAY}&to=${DAY}&model=rare-model&quantization=q4_k_m`,
  );
  assert.equal(quantizationOnly.status, 200);
  assert.ok(quantizationOnly.body.models.length > 0);
  assert.ok(
    quantizationOnly.body.models.every(
      (row) => row.variant === null && row.quantization === 'q4_k_m',
    ),
  );
  const wrongQuantization = await get<Answer>(
    `/v1/stats/models?from=${DAY}&to=${DAY}&model=rare-model&quantization=q8`,
  );
  assert.equal(wrongQuantization.status, 200);
  assert.equal(wrongQuantization.body.models.length, 0);
  const absent = await get<Answer>(
    `/v1/stats/models?from=${DAY}&to=${DAY}&model=never-existed`,
  );
  assert.equal(absent.status, 200);
  assert.equal(absent.body.models.length, 0);
});

void test('malformed exact lookup parameters answer 400', async () => {
  const database = createCollectorD1();
  const get = windowCollector(database, NOW);
  for (const tail of [
    '&model=',
    '&model=a&model=b',
    '&variant=fp16',
    '&quantization=q4',
    '&model=a&variant=',
    '&model=a&variant=x&variant=y',
    '&model=a&quantization=',
    '&model=a&quantization=x&quantization=y',
    '&model=has%20space',
    '&model=unicode-%C3%A9',
    `&model=${'x'.repeat(129)}`,
  ])
    assert.equal(
      (await get<Answer>(`/v1/stats/models?from=${DAY}&to=${DAY}${tail}`))
        .status,
      400,
    );
  assert.equal(
    (await get<Answer>(`/v1/stats/models?from=${DAY}&to=${DAY}&model=a/b`))
      .status,
    200,
  );
});
