import assert from 'node:assert/strict';
import test from 'node:test';

import { runAggregation } from '@gyblos/metrics-collector/aggregate';
import { AGGREGATES } from '@gyblos/metrics-collector/constants';
import { decodeSpeed, latency } from '@gyblos/metrics-collector/stats-shape';
import type { ModelSelection } from '@gyblos/protocol/control-types';

import { DEVNET_CHAIN } from './support/metrics-collector';
import {
  DAY,
  DAY_START,
  HOUR,
  insertEnvelope,
  insertObservation,
  insertReceipt,
  NOW,
  SELLER_A,
  SELLER_B,
} from './support/metrics-collector-aggregates';
import { createCollectorD1 } from './support/metrics-collector-d1';
import {
  windowCollector,
  windowQuery,
} from './support/metrics-collector-windows';

const PROBE = 'c4'.repeat(32);
const request = (name: string) => name.padEnd(32, '0');

function buckets(edges: readonly number[], ...samples: number[]) {
  const values = Array<number>(edges.length + 1).fill(0);
  for (const sample of samples) {
    const index = edges.findIndex((edge) => sample < edge);
    values[index === -1 ? values.length - 1 : index]! += 1;
  }
  return JSON.stringify(values);
}
const firstText = (...samples: number[]) =>
  buckets(AGGREGATES.latencyBucketsMs, ...samples);
const tpot = (...samples: number[]) =>
  buckets(AGGREGATES.tpotBucketsMs, ...samples);
const tokensPerSecond = (...samples: number[]) =>
  buckets(AGGREGATES.tokensPerSecondBuckets, ...samples);

function probeData(database: ReturnType<typeof createCollectorD1>) {
  const envelope = insertEnvelope(database, 'buyer', DAY_START + 3 * HOUR);
  const observe = (
    requestId: string,
    at: number,
    fields: Record<string, unknown> & { type: string },
    seller = SELLER_A,
    selection: ModelSelection = {
      modelId: 'synthetic/model',
      variant: null,
      quantization: null,
    },
  ) =>
    insertObservation(
      database,
      envelope,
      {
        at,
        requestId,
        sellerNodeId: seller,
        buyerNodeId: PROBE,
        streaming: true,
        selection,
        model: selection.modelId,
        ...fields,
      },
      at,
      'collector_probe_observations',
    );
  const at = DAY_START + 3 * HOUR;
  observe(request('a1'), at, { type: 'first_token', firstTokenMs: 300 });
  const done = { type: 'completed', totalMs: 1300, firstTextMs: 400 };
  const usage = (outputTokens: number) => ({
    usage: { inputTokens: 3, outputTokens, reasoningTokens: null },
  });
  observe(request('a1'), at, { ...done, ...usage(11) });
  observe(request('a1'), at, { ...done, ...usage(11), firstTextMs: 1500 });
  observe(request('a2'), at, {
    type: 'failed',
    totalMs: 2600,
    firstTextMs: 2500,
  });
  observe(request('a3'), at, {
    type: 'completed',
    streaming: false,
    totalMs: 900,
    ...usage(5),
  });
  observe(request('a4'), at, { type: 'refused', refusal: 'daily_limit' });
  const other = { modelId: 'other/model', variant: 'q4', quantization: null };
  const later = DAY_START + 5 * HOUR;
  observe(
    request('b1'),
    later,
    { type: 'first_token', firstTokenMs: 1000 },
    SELLER_B,
    other,
  );
  observe(
    request('b1'),
    later,
    { type: 'completed', totalMs: 3000, firstTextMs: 1100, ...usage(21) },
    SELLER_B,
    other,
  );
}

void test('probe requests roll up per seller, model and hour, and the day sums its hours', async () => {
  const database = createCollectorD1();
  probeData(database);

  await runAggregation(database, NOW, DEVNET_CHAIN);

  const hour = Math.floor(DAY_START / AGGREGATES.hourMs);
  const select = (table: string, key: string) =>
    database
      .rows(
        `SELECT ${key}, seller_node_id, model_id, variant, quantization, completed, failed,
          first_text_hist, tpot_hist, tokens_per_second_hist FROM ${table} ORDER BY seller_node_id`,
      )
      .map((row) => ({ ...row }));
  const rows = (keyed: (offset: number) => Record<string, unknown>) => [
    {
      ...keyed(3),
      seller_node_id: SELLER_A,
      model_id: 'synthetic/model',
      variant: '',
      quantization: '',
      completed: 2,
      failed: 1,
      first_text_hist: firstText(400, 2500),
      tpot_hist: tpot(100),
      tokens_per_second_hist: tokensPerSecond(10),
    },
    {
      ...keyed(5),
      seller_node_id: SELLER_B,
      model_id: 'other/model',
      variant: 'q4',
      quantization: '',
      completed: 1,
      failed: 0,
      first_text_hist: firstText(1100),
      tpot_hist: tpot(100),
      tokens_per_second_hist: tokensPerSecond(10),
    },
  ];
  assert.deepEqual(
    select('collector_agg_probe_hourly', 'hour'),
    rows((offset) => ({ hour: hour + offset })),
  );
  assert.deepEqual(
    select('collector_agg_probe_daily', 'day'),
    rows(() => ({ day: DAY })),
  );
});

void test('the seller answers its probe figures per model apart from real use, for a day range and a window', async () => {
  const database = createCollectorD1();
  insertReceipt(database, {
    requestId: request('r1'),
    receivedAt: DAY_START + 3 * HOUR,
  });
  probeData(database);
  await runAggregation(database, NOW, DEVNET_CHAIN);
  const get = windowCollector(database, NOW);
  const probeA = {
    modelId: 'synthetic/model',
    variant: null,
    quantization: null,
    completed: 2,
    failed: 1,
    firstText: latency(firstText(400, 2500)),
    decode: decodeSpeed(tpot(100), tokensPerSecond(10)),
  };
  const probeB = {
    modelId: 'other/model',
    variant: 'q4',
    quantization: null,
    completed: 1,
    failed: 0,
    firstText: latency(firstText(1100)),
    decode: decodeSpeed(tpot(100), tokensPerSecond(10)),
  };
  for (const query of [
    `from=${DAY}&to=${DAY}`,
    windowQuery(DAY_START, DAY_START + 24 * HOUR),
  ]) {
    const read = async (seller: string) =>
      (
        await get<{
          models: {
            modelId: string;
            free: { outcomes: { completed: number } } | null;
          }[];
          probe: unknown;
        }>(`/v1/stats/sellers/${seller}?${query}`)
      ).body;
    const a = await read(SELLER_A);
    assert.deepEqual(a.probe, [probeA], query);
    assert.deepEqual(
      a.models.map((model) => [model.modelId, model.free?.outcomes.completed]),
      [['synthetic/model', 1]],
      query,
    );
    const b = await read(SELLER_B);
    assert.deepEqual(b.probe, [probeB], query);
    assert.deepEqual(b.models, [], query);
  }
});

void test('the all-time seller answer lists probe figures from before its first real use', async () => {
  const database = createCollectorD1();
  probeData(database);
  await runAggregation(database, NOW, DEVNET_CHAIN);
  const get = windowCollector(database, NOW);
  const { body } = await get<{ probe: { modelId: string }[] }>(
    `/v1/stats/sellers/${SELLER_B}?range=all`,
  );
  assert.deepEqual(
    body.probe.map((entry) => entry.modelId),
    ['other/model'],
  );
});
