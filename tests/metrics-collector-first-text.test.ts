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
import { createMemoryStorage } from '@gyblos/metrics-collector/storage-memory';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  OBSERVATION_UPLOAD,
  signObservationUpload,
} from '@gyblos/protocol/observation-upload';
import {
  RECEIPT_UPLOAD_ARCHES,
  RECEIPT_UPLOAD_CLIENTS,
  RECEIPT_UPLOAD_PLATFORMS,
} from '@gyblos/protocol/receipt-upload';

import {
  DEVNET_CHAIN,
  fakeLimiter,
  responseJson,
  testCollector,
} from './support/metrics-collector';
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
import { receiptSigner } from './support/receipt-fixture';
import { T0 } from './support/receipt-upload';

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
  observe(request('a4'), {
    type: 'completed',
    buyerNodeId: '99'.repeat(32),
    firstTextMs: 10,
  });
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

void test('a time to first text lands in its receipt hour and the day sums its hours', async () => {
  const database = createCollectorD1();
  insertReceipt(database, {
    requestId: request('a1'),
    receivedAt: DAY_START + 3 * HOUR,
  });
  insertReceipt(database, {
    requestId: request('a2'),
    receivedAt: DAY_START + 5 * HOUR,
  });
  const observe = seed(database, DAY_START + 6 * HOUR);
  observe(request('a1'), { type: 'completed', firstTextMs: 900 });
  observe(request('a2'), { type: 'completed', firstTextMs: 2500 });

  await runAggregation(database, NOW, DEVNET_CHAIN);

  const hour = Math.floor(DAY_START / AGGREGATES.hourMs);
  assert.deepEqual(
    database
      .rows(
        'SELECT hour, first_text_hist FROM collector_agg_seller_first_text_hourly ORDER BY hour',
      )
      .map((row) => ({ ...row })),
    [
      { hour: hour + 3, first_text_hist: JSON.stringify(buckets(900)) },
      { hour: hour + 5, first_text_hist: JSON.stringify(buckets(2500)) },
    ],
  );
  assert.deepEqual(
    database
      .rows(
        'SELECT day, first_text_hist FROM collector_agg_seller_first_text_daily',
      )
      .map((row) => ({ ...row })),
    [{ day: DAY, first_text_hist: JSON.stringify(buckets(900, 2500)) }],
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

void test('ingest accepts the time to first text on buyer completions and refuses it elsewhere', async () => {
  const buyer = receiptSigner();
  const completed = {
    type: 'completed',
    at: T0 - 10,
    role: P2P_ROLES.BUYER,
    requestId: '33'.repeat(16),
    buyerNodeId: buyer.nodeId,
    sellerNodeId: SELLER_A,
    engineKind: null,
    selection: {
      modelId: 'synthetic/model',
      variant: null,
      quantization: null,
    },
    streaming: true,
    usage: { inputTokens: 3, outputTokens: 4, reasoningTokens: null },
    sizes: { inputBytes: 5, outputBytes: 6, inputChars: 5, outputChars: 6 },
    totalMs: 2400,
    finishReason: 'stop',
    firstTextMs: 1250,
  };
  const firstToken = {
    ...completed,
    type: 'first_token',
    firstTokenMs: 900,
    usage: undefined,
    sizes: undefined,
    totalMs: undefined,
    finishReason: undefined,
  };
  const upload = async (event: object) => {
    const { app } = testCollector(createMemoryStorage().storage);
    const signed = await signObservationUpload(
      {
        version: OBSERVATION_UPLOAD.version,
        uploaderNodeId: buyer.nodeId,
        role: P2P_ROLES.BUYER,
        client: {
          kind: RECEIPT_UPLOAD_CLIENTS.BUYER_DESKTOP,
          appVersion: '0.1.0-beta.12',
          platform: RECEIPT_UPLOAD_PLATFORMS.MACOS,
          arch: RECEIPT_UPLOAD_ARCHES.ARM64,
        },
        sentAt: T0,
        nonce: 'ab'.repeat(OBSERVATION_UPLOAD.nonceBytes),
        events: [JSON.parse(JSON.stringify(event)) as Record<string, unknown>],
      },
      buyer.sign,
    );
    const response = await app.request(`${ORIGIN}/v1/observations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(signed),
    });
    return (await responseJson(response)).status;
  };
  assert.equal(await upload(completed), 200);
  assert.equal(await upload({ ...completed, firstTextMs: -1 }), 400);
  assert.equal(await upload({ ...firstToken, firstTextMs: undefined }), 200);
  assert.equal(await upload(firstToken), 400);
});
