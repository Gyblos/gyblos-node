import assert from 'node:assert/strict';
import test from 'node:test';

import { DEVNET_USDC } from '@gyblos/config/network';
import { runAggregation } from '@gyblos/metrics-collector/aggregate';
import { runChainIndex } from '@gyblos/metrics-collector/chain/indexer';
import { AGGREGATES, CHAIN_INDEX } from '@gyblos/metrics-collector/constants';
import type { ModelStats, SellerStats } from '@gyblos/metrics-collector/stats';
import type {
  ChainStats,
  ChainWindowStats,
} from '@gyblos/metrics-collector/stats-chain';
import type {
  ModelWindowStats,
  SellerWindowStats,
} from '@gyblos/metrics-collector/stats-window';

import { DEVNET_CHAIN } from './support/metrics-collector';
import {
  DAY,
  DAY_START,
  HOUR,
  insertReceipt,
  SELLER_A,
  SELLER_B,
} from './support/metrics-collector-aggregates';
import { endpoints, fakeChainRpc } from './support/metrics-collector-chain';
import { lifecycle } from './support/metrics-collector-chain-rows';
import { createCollectorD1 } from './support/metrics-collector-d1';
import {
  MINUTE,
  windowCollector,
  windowQuery,
} from './support/metrics-collector-windows';

const buyer = (index: number) => index.toString(16).padStart(64, '0');
const NEXT_DAY = DAY_START + 24 * HOUR;
const NEXT_DAY_TEXT = new Date(NEXT_DAY).toISOString().slice(0, 10);
const LATER = DAY_START + 50 * HOUR;
const batchesSince = (
  database: ReturnType<typeof createCollectorD1>,
  from: number,
) => new Set(database.log.slice(from).map((entry) => entry.batch)).size;
const withoutBuyers = (side: object | null) =>
  side &&
  Object.fromEntries(
    Object.entries(side).filter(
      ([key]) => key !== 'buyers' && key !== 'withheld',
    ),
  );

const withoutObserved = (side: object | null) =>
  side &&
  Object.fromEntries(
    Object.entries(side).filter(([key]) => key !== 'observed'),
  );

function seedModels(database: ReturnType<typeof createCollectorD1>) {
  insertReceipt(database, { receivedAt: DAY_START + HOUR });
  insertReceipt(database, {
    seller: SELLER_B,
    model: 'synthetic/other',
    variant: 'q4',
    receivedAt: NEXT_DAY + HOUR,
  });
  insertReceipt(database, {
    paid: true,
    payer: 'Wallet',
    amountAtomic: '9',
    channelDeposit: '9',
    receivedAt: NEXT_DAY + 2 * HOUR,
  });
}

void test('a models window sums each model over the hourly totals with its sellers, without observations, and refuses cuts', async () => {
  const database = createCollectorD1();
  seedModels(database);
  await runAggregation(database, LATER, DEVNET_CHAIN);
  const get = windowCollector(database, LATER);

  const daily = await get<ModelStats>(
    `/v1/stats/models?from=${DAY}&to=${NEXT_DAY_TEXT}`,
  );
  const before = database.log.length;
  const windowed = await get<ModelWindowStats>(
    `/v1/stats/models?${windowQuery(DAY_START, NEXT_DAY + 24 * HOUR)}`,
  );

  assert.equal(windowed.status, 200);
  assert.equal(batchesSince(database, before), 1);
  assert.deepEqual(
    windowed.body.models,
    daily.body.models.map(({ free, paid, ...model }) => ({
      ...model,
      free: withoutObserved(free),
      paid: withoutObserved(paid),
    })),
  );
  for (const model of windowed.body.models)
    for (const side of [model.free, model.paid])
      if (side) assert.equal(Object.hasOwn(side, 'observed'), false);

  const partial = await get<ModelWindowStats>(
    `/v1/stats/models?${windowQuery(NEXT_DAY, LATER - 2 * HOUR)}`,
  );
  assert.deepEqual(
    partial.body.models.map((model) => [
      model.modelId,
      model.free?.requests.headline ?? 0,
      model.paid?.authorizedAtomic ?? null,
    ]),
    [
      ['synthetic/model', 0, '9'],
      ['synthetic/other', 1, null],
    ],
  );

  const cut = await get<{ error: string }>(
    `/v1/stats/models?${windowQuery(DAY_START, NEXT_DAY + 24 * HOUR, [NEXT_DAY])}`,
  );
  assert.equal(cut.status, 400);
});

void test('a seller window buckets one seller per side without buyer counts, like its daily totals', async () => {
  const database = createCollectorD1();
  for (let index = 0; index < AGGREGATES.minPublicBuyers; index++)
    insertReceipt(database, {
      buyer: buyer(index),
      receivedAt: DAY_START + index * HOUR,
    });
  insertReceipt(database, { receivedAt: NEXT_DAY + HOUR });
  insertReceipt(database, {
    paid: true,
    payer: 'Wallet',
    amountAtomic: '4',
    channelDeposit: '4',
    receivedAt: NEXT_DAY + 2 * HOUR,
  });
  insertReceipt(database, { seller: SELLER_B, receivedAt: NEXT_DAY + HOUR });
  await runAggregation(database, LATER, DEVNET_CHAIN);
  const get = windowCollector(database, LATER);
  const path = `/v1/stats/sellers/${SELLER_A}`;

  const daily = await get<SellerStats>(
    `${path}?from=${DAY}&to=${NEXT_DAY_TEXT}`,
  );
  const before = database.log.length;
  const windowed = await get<SellerWindowStats>(
    `${path}?${windowQuery(DAY_START, NEXT_DAY + 24 * HOUR, [NEXT_DAY])}`,
  );

  assert.equal(windowed.status, 200);
  assert.equal(batchesSince(database, before), 1);
  assert.equal(windowed.body.nodeId, SELLER_A);
  assert.equal(windowed.body.historyStart, DAY_START);
  assert.deepEqual(
    windowed.body.buckets.map((bucket) => [
      bucket.start,
      bucket.end,
      bucket.coverage,
      bucket.free,
      bucket.paid,
    ]),
    daily.body.days.map((day, index) => [
      DAY_START + index * 24 * HOUR,
      NEXT_DAY + index * 24 * HOUR,
      'final',
      withoutBuyers(day.free),
      withoutBuyers(day.paid),
    ]),
  );
  assert.deepEqual(windowed.body.models, daily.body.models);
  for (const bucket of windowed.body.buckets)
    for (const side of [bucket.free, bucket.paid])
      if (side) assert.equal(Object.hasOwn(side, 'buyers'), false);

  const plans = database.log.slice(before).map((statement) =>
    database.raw
      .prepare('EXPLAIN QUERY PLAN ' + statement.sql)
      .all(...statement.params)
      .map((row) => String(row.detail))
      .join(' | '),
  );
  assert.ok(
    plans.some((plan) =>
      plan.includes('collector_agg_seller_hourly_by_seller'),
    ),
    plans.join(' / '),
  );

  const badNode = await get<{ error: string }>(
    `/v1/stats/sellers/xyz?${windowQuery(DAY_START, NEXT_DAY)}`,
  );
  assert.equal(badNode.status, 400);
});

void test('a chain window answers Gyblos-claimed activity per hour-grid bucket, without program-wide counts, like the daily rows', async () => {
  const database = createCollectorD1();
  await runChainIndex(
    database,
    endpoints(fakeChainRpc(lifecycle(DEVNET_USDC)).rpc),
    1000,
    DEVNET_CHAIN,
  );
  await runAggregation(database, 2000, DEVNET_CHAIN);
  const now = Date.UTC(2026, 10, 3, 12);
  const get = windowCollector(database, now);
  const first = Date.UTC(2026, 10, 1);
  const second = Date.UTC(2026, 10, 2);
  const third = Date.UTC(2026, 10, 3);

  const daily = await get<ChainStats>(
    '/v1/stats/chain?from=2026-11-01&to=2026-11-02',
  );
  const before = database.log.length;
  const windowed = await get<ChainWindowStats>(
    `/v1/stats/chain?${windowQuery(first, third, [second])}`,
  );

  assert.equal(windowed.status, 200);
  assert.equal(batchesSince(database, before), 1);
  assert.deepEqual(
    [
      windowed.body.start,
      windowed.body.end,
      windowed.body.mint,
      windowed.body.index,
    ],
    [
      first,
      third,
      DEVNET_USDC,
      {
        backfillDone: true,
        updatedAt: 1000,
        payoutsReadTo: null,
        historyFloorMs: CHAIN_INDEX.historyFloorMs,
      },
    ],
  );
  for (const bucket of windowed.body.buckets)
    assert.equal(Object.hasOwn(bucket, 'program'), false);
  assert.deepEqual(
    windowed.body.buckets.map((bucket) => bucket.gyblosClaimed),
    daily.body.days.map((day) => day.gyblosClaimed),
  );

  const hours = await get<ChainWindowStats>(
    `/v1/stats/chain?${windowQuery(
      second,
      second + 24 * HOUR,
      Array.from({ length: 23 }, (_, index) => second + (index + 1) * HOUR),
    )}`,
  );
  assert.equal(hours.body.buckets.length, 24);
  assert.equal(
    hours.body.buckets.reduce(
      (sum, bucket) => sum + (bucket.gyblosClaimed?.instructions.open ?? 0),
      0,
    ),
    1,
  );

  const fromEpoch = database.log.length;
  const all = await get<ChainWindowStats>(
    `/v1/stats/chain?${windowQuery(0, third, [second], true)}`,
  );
  assert.equal(all.status, 200);
  assert.deepEqual(
    all.body.buckets.map((bucket) => bucket.start),
    [0, second],
  );
  const chainSql = database.log
    .slice(fromEpoch)
    .map((statement) => statement.sql)
    .join('\n');
  assert.ok(chainSql.includes(`>= ${CHAIN_INDEX.historyFloorMs}`));
  assert.ok(!/>= 0\b/.test(chainSql));

  for (const query of [
    windowQuery(first + 5 * MINUTE, third),
    windowQuery(first, third, [second + 30 * MINUTE]),
    windowQuery(first, now + HOUR),
  ]) {
    const refused = await get<{ error: string }>(`/v1/stats/chain?${query}`);
    assert.equal(refused.status, 400, query);
  }
});
