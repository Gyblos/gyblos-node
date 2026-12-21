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

import { DEVNET_CHAIN, fakeLimiter } from './support/metrics-collector';
import {
  DAY,
  DAY_START,
  HOUR,
  insertEnvelope,
  insertObservation,
  insertReceipt,
  NOW,
  SELLER_A,
} from './support/metrics-collector-aggregates';
import { createCollectorD1 } from './support/metrics-collector-d1';
import { windowQuery } from './support/metrics-collector-windows';

const ORIGIN = 'https://collector.test';
const BUYER = 'c3'.repeat(32);
const LATENCY = AGGREGATES.latencyBucketsMs;
const request = (name: string) => name.padEnd(32, '0');

function buckets(...samples: number[]) {
  const values = Array<number>(LATENCY.length + 1).fill(0);
  for (const sample of samples) {
    const index = LATENCY.findIndex((edge) => sample < edge);
    values[index === -1 ? values.length - 1 : index]! += 1;
  }
  return values;
}

function seed(database: ReturnType<typeof createCollectorD1>, at: number) {
  const buyer = insertEnvelope(database, 'buyer', at);
  return (
    requestId: string,
    fields: Record<string, unknown> & { type: string },
    envelope = buyer,
  ) =>
    insertObservation(database, envelope, {
      at,
      requestId,
      sellerNodeId: SELLER_A,
      buyerNodeId: BUYER,
      streaming: true,
      ...fields,
    });
}

function collector(database: ReturnType<typeof createCollectorD1>, now = NOW) {
  return createMetricsCollector({
    chain: DEVNET_CHAIN,
    storage: createD1Storage(database),
    stats: statsReader(database, DEVNET_CHAIN),
    limiters: {
      [COLLECTOR_LIMITERS.IP]: fakeLimiter(),
      [COLLECTOR_LIMITERS.NODE]: fakeLimiter(),
      [COLLECTOR_LIMITERS.GLOBAL]: fakeLimiter(),
      [COLLECTOR_LIMITERS.READ]: fakeLimiter(),
    },
    now: () => now,
  });
}

void test('buyer times to first text join their receipt per seller, model, paid flag, hour and day', async () => {
  const database = createCollectorD1();
  const at = DAY_START + 3 * HOUR;
  for (const name of ['a1', 'a2', 'a3', 'a4', 'a5'])
    insertReceipt(database, { requestId: request(name), receivedAt: at });
  insertReceipt(database, {
    requestId: request('b1'),
    receivedAt: at,
    paid: true,
  });
  insertReceipt(database, {
    requestId: request('d1'),
    receivedAt: at,
    status: 'disputed',
  });
  const observe = seed(database, at);
  observe(request('a1'), { type: 'completed', firstTextMs: 900 });
  observe(request('a1'), { type: 'completed', firstTextMs: 1500 });
  observe(request('a2'), { type: 'failed', firstTextMs: 2500 });
  observe(request('a3'), {
    type: 'completed',
    streaming: false,
    firstTextMs: 5,
  });
  observe(request('a4'), { type: 'completed' });
  observe(request('a5'), { type: 'first_token', firstTokenMs: 40 });
  observe(request('b1'), { type: 'completed', firstTextMs: 7000 });
  observe(request('d1'), { type: 'completed', firstTextMs: 10 });
  observe(request('ff'), { type: 'completed', firstTextMs: 10 });
  observe(
    request('a5'),
    { type: 'completed', firstTextMs: 10 },
    insertEnvelope(database, 'seller', at),
  );

  await runAggregation(database, NOW, DEVNET_CHAIN);

  const hour = Math.floor(at / AGGREGATES.hourMs);
  const select = (table: string, key: string) =>
    database
      .rows(
        `SELECT ${key}, seller_node_id, model_id, paid, first_text_hist FROM ${table} ORDER BY paid`,
      )
      .map((row) => ({ ...row }));
  const rows = (key: string, value: string | number) => [
    {
      [key]: value,
      seller_node_id: SELLER_A,
      model_id: 'synthetic/model',
      paid: 0,
      first_text_hist: JSON.stringify(buckets(900, 2500)),
    },
    {
      [key]: value,
      seller_node_id: SELLER_A,
      model_id: 'synthetic/model',
      paid: 1,
      first_text_hist: JSON.stringify(buckets(7000)),
    },
  ];
  assert.deepEqual(
    select('collector_agg_seller_first_text_hourly', 'hour'),
    rows('hour', hour),
  );
  assert.deepEqual(
    select('collector_agg_seller_first_text_daily', 'day'),
    rows('day', DAY),
  );
});

void test('the seller answers p50 and p95 of the end-to-end time to first text per model side, for a day range and a window', async () => {
  const database = createCollectorD1();
  const at = DAY_START + 3 * HOUR;
  insertReceipt(database, { requestId: request('a1'), receivedAt: at });
  insertReceipt(database, { requestId: request('a2'), receivedAt: at });
  const observe = seed(database, at);
  observe(request('a1'), { type: 'completed', firstTextMs: 900 });
  observe(request('a2'), { type: 'completed', firstTextMs: 2500 });
  await runAggregation(database, NOW, DEVNET_CHAIN);
  const app = collector(database);
  const expected = {
    samples: 2,
    p50Ms: 1000,
    p95Ms: 5000,
    bucketsMs: LATENCY,
    counts: buckets(900, 2500),
  };
  for (const query of [
    `from=${DAY}&to=${DAY}`,
    windowQuery(DAY_START, DAY_START + 24 * HOUR),
  ]) {
    const response = await app.request(
      `${ORIGIN}/v1/stats/sellers/${SELLER_A}?${query}`,
    );
    const body = (await response.json()) as {
      models: { free: { firstText: unknown } | null; paid: unknown }[];
    };
    assert.deepEqual(body.models[0]!.free?.firstText, expected, query);
    assert.equal(body.models[0]!.paid, null);
  }
});

void test('a seller model side without a buyer time to first text answers null', async () => {
  const database = createCollectorD1();
  insertReceipt(database, { receivedAt: DAY_START + 3 * HOUR });
  await runAggregation(database, NOW, DEVNET_CHAIN);
  const response = await collector(database).request(
    `${ORIGIN}/v1/stats/sellers/${SELLER_A}?from=${DAY}&to=${DAY}`,
  );
  const body = (await response.json()) as {
    models: { free: { firstText: unknown } | null }[];
  };
  assert.equal(body.models[0]!.free?.firstText, null);
});
