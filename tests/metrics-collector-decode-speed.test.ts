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
  insertReceipt,
  NOW,
  SELLER_A,
} from './support/metrics-collector-aggregates';
import { createCollectorD1 } from './support/metrics-collector-d1';
import { windowQuery } from './support/metrics-collector-windows';

const ORIGIN = 'https://collector.test';
const TPOT = AGGREGATES.tpotBucketsMs;
const TPS = AGGREGATES.tokensPerSecondBuckets;

function counts(edges: readonly number[], samples: number[]) {
  const values = Array<number>(edges.length + 1).fill(0);
  for (const sample of samples) {
    const index = edges.findIndex((edge) => sample < edge);
    values[index === -1 ? values.length - 1 : index]! += 1;
  }
  return values;
}

void test('streamed completions give time per output token and tokens per second from the seller clock', async () => {
  const database = createCollectorD1();
  const at = DAY_START + 3 * HOUR;
  insertReceipt(database, {
    receivedAt: at,
    firstTokenMs: 200,
    totalMs: 1200,
    outputTokens: 21,
  });
  insertReceipt(database, {
    receivedAt: at,
    firstTokenMs: 100,
    totalMs: 2100,
    outputTokens: 11,
  });
  insertReceipt(database, {
    receivedAt: at,
    streaming: false,
    firstTokenMs: 900,
    totalMs: 900,
    outputTokens: 20,
  });
  insertReceipt(database, {
    receivedAt: at,
    firstTokenMs: 100,
    totalMs: 400,
    outputTokens: 1,
  });
  insertReceipt(database, {
    receivedAt: at,
    firstTokenMs: null,
    totalMs: 900,
    outputTokens: 20,
  });
  insertReceipt(database, {
    receivedAt: at,
    outcome: 'failed',
    firstTokenMs: 100,
    totalMs: 1100,
    outputTokens: 20,
  });
  insertReceipt(database, {
    receivedAt: at,
    status: 'disputed',
    firstTokenMs: 100,
    totalMs: 1100,
    outputTokens: 20,
  });
  insertReceipt(database, {
    receivedAt: at,
    paid: true,
    firstTokenMs: 100,
    totalMs: 1100,
    outputTokens: 11,
  });

  await runAggregation(database, NOW, DEVNET_CHAIN);

  const rows = database
    .rows(
      'SELECT hour, seller_node_id, model_id, paid, tpot_hist, tokens_per_second_hist FROM collector_agg_seller_speed_hourly ORDER BY paid',
    )
    .map((row) => ({ ...row }));
  const hour = Math.floor(at / AGGREGATES.hourMs);
  assert.deepEqual(rows, [
    {
      hour,
      seller_node_id: SELLER_A,
      model_id: 'synthetic/model',
      paid: 0,
      tpot_hist: JSON.stringify(counts(TPOT, [50, 200])),
      tokens_per_second_hist: JSON.stringify(counts(TPS, [20, 5])),
    },
    {
      hour,
      seller_node_id: SELLER_A,
      model_id: 'synthetic/model',
      paid: 1,
      tpot_hist: JSON.stringify(counts(TPOT, [100])),
      tokens_per_second_hist: JSON.stringify(counts(TPS, [10])),
    },
  ]);
});

void test('the seller route answers p50 and p95 of time per token and p5 of tokens per second per model and paid flag', async () => {
  const database = createCollectorD1();
  const at = DAY_START + 3 * HOUR;
  insertReceipt(database, {
    receivedAt: at,
    firstTokenMs: 200,
    totalMs: 1200,
    outputTokens: 21,
  });
  insertReceipt(database, {
    receivedAt: at,
    firstTokenMs: 100,
    totalMs: 2100,
    outputTokens: 11,
  });
  await runAggregation(database, NOW, DEVNET_CHAIN);
  const limiters = {
    [COLLECTOR_LIMITERS.IP]: fakeLimiter(),
    [COLLECTOR_LIMITERS.NODE]: fakeLimiter(),
    [COLLECTOR_LIMITERS.GLOBAL]: fakeLimiter(),
    [COLLECTOR_LIMITERS.READ]: fakeLimiter(),
  };
  const app = createMetricsCollector({
    chain: DEVNET_CHAIN,
    storage: createD1Storage(database),
    stats: statsReader(database, DEVNET_CHAIN),
    limiters,
    now: () => NOW,
  });

  const response = await app.request(
    `${ORIGIN}/v1/stats/sellers/${SELLER_A}?from=${DAY}&to=${DAY}`,
  );
  const body = (await response.json()) as {
    models: { free: { decode: unknown } | null; paid: unknown }[];
  };
  assert.deepEqual(body.models[0]!.free?.decode, {
    samples: 2,
    tpot: {
      p50Ms: 100,
      p95Ms: 500,
      bucketsMs: TPOT,
      counts: counts(TPOT, [50, 200]),
    },
    tokensPerSecond: {
      p50Min: 5,
      p5Min: 5,
      bucketsTokensPerSecond: TPS,
      counts: counts(TPS, [20, 5]),
    },
  });
  assert.equal(body.models[0]!.paid, null);
});

void test('decode follows the day range and the window, and each hour counts once', async () => {
  const database = createCollectorD1();
  const next = DAY_START + 24 * HOUR;
  const later = DAY_START + 72 * HOUR;
  insertReceipt(database, {
    receivedAt: DAY_START + 3 * HOUR,
    firstTokenMs: 200,
    totalMs: 1200,
    outputTokens: 21,
  });
  insertReceipt(database, {
    receivedAt: next + 3 * HOUR,
    firstTokenMs: 100,
    totalMs: 2100,
    outputTokens: 11,
  });
  await runAggregation(database, later, DEVNET_CHAIN);
  const app = createMetricsCollector({
    chain: DEVNET_CHAIN,
    storage: createD1Storage(database),
    stats: statsReader(database, DEVNET_CHAIN),
    limiters: {
      [COLLECTOR_LIMITERS.IP]: fakeLimiter(),
      [COLLECTOR_LIMITERS.NODE]: fakeLimiter(),
      [COLLECTOR_LIMITERS.GLOBAL]: fakeLimiter(),
      [COLLECTOR_LIMITERS.READ]: fakeLimiter(),
    },
    now: () => later,
  });
  const read = async (path: string) =>
    (await app.request(`${ORIGIN}${path}`)).json() as Promise<{
      models: {
        free: {
          decode: { samples: number; tpot: { p50Ms: number | null } };
        } | null;
      }[];
    }>;

  const day = await read(`/v1/stats/sellers/${SELLER_A}?from=${DAY}&to=${DAY}`);
  assert.deepEqual(
    [
      day.models[0]!.free?.decode.samples,
      day.models[0]!.free?.decode.tpot.p50Ms,
    ],
    [1, 100],
  );
  const secondDay = await read(
    `/v1/stats/sellers/${SELLER_A}?${windowQuery(next, next + 24 * HOUR)}`,
  );
  assert.deepEqual(
    [
      secondDay.models[0]!.free?.decode.samples,
      secondDay.models[0]!.free?.decode.tpot.p50Ms,
    ],
    [1, 500],
  );
  const twoDays = await read(
    `/v1/stats/sellers/${SELLER_A}?from=${DAY}&to=2026-11-17`,
  );
  assert.equal(twoDays.models[0]!.free?.decode.samples, 2);
  const bothDays = await read(
    `/v1/stats/models?${windowQuery(DAY_START, next + 24 * HOUR)}`,
  );
  assert.equal(bothDays.models[0]!.free?.decode.samples, 2);
});

void test('the day aggregate keeps one daily decode row per model that sums its hourly rows', async () => {
  const database = createCollectorD1();
  insertReceipt(database, {
    receivedAt: DAY_START + 3 * HOUR,
    firstTokenMs: 200,
    totalMs: 1200,
    outputTokens: 21,
  });
  insertReceipt(database, {
    receivedAt: DAY_START + 5 * HOUR,
    firstTokenMs: 100,
    totalMs: 2100,
    outputTokens: 11,
  });
  await runAggregation(database, NOW, DEVNET_CHAIN);

  const rows = database
    .rows(
      'SELECT day, seller_node_id, model_id, paid, tpot_hist, tokens_per_second_hist FROM collector_agg_seller_speed_daily',
    )
    .map((row) => ({ ...row }));
  assert.deepEqual(rows, [
    {
      day: DAY,
      seller_node_id: SELLER_A,
      model_id: 'synthetic/model',
      paid: 0,
      tpot_hist: JSON.stringify(counts(TPOT, [50, 200])),
      tokens_per_second_hist: JSON.stringify(counts(TPS, [20, 5])),
    },
  ]);
});

void test('a day range reads its decode from the daily table, not the hourly one', async () => {
  const database = createCollectorD1();
  insertReceipt(database, {
    receivedAt: DAY_START + 3 * HOUR,
    firstTokenMs: 200,
    totalMs: 1200,
    outputTokens: 21,
  });
  await runAggregation(database, NOW, DEVNET_CHAIN);
  await database.prepare('DELETE FROM collector_agg_seller_speed_hourly').run();
  const app = createMetricsCollector({
    chain: DEVNET_CHAIN,
    storage: createD1Storage(database),
    stats: statsReader(database, DEVNET_CHAIN),
    limiters: {
      [COLLECTOR_LIMITERS.IP]: fakeLimiter(),
      [COLLECTOR_LIMITERS.NODE]: fakeLimiter(),
      [COLLECTOR_LIMITERS.GLOBAL]: fakeLimiter(),
      [COLLECTOR_LIMITERS.READ]: fakeLimiter(),
    },
    now: () => NOW,
  });

  const response = await app.request(
    `${ORIGIN}/v1/stats/sellers/${SELLER_A}?from=${DAY}&to=${DAY}`,
  );
  const body = (await response.json()) as {
    models: { free: { decode: { samples: number } | null } | null }[];
  };
  assert.equal(body.models[0]!.free?.decode?.samples, 1);
});

void test('a time per token past the last bucket has no percentile, and a zero-length decode is not counted', async () => {
  const database = createCollectorD1();
  const at = DAY_START + 3 * HOUR;
  insertReceipt(database, {
    receivedAt: at,
    firstTokenMs: 100,
    totalMs: 6100,
    outputTokens: 2,
  });
  insertReceipt(database, {
    receivedAt: at,
    firstTokenMs: 500,
    totalMs: 500,
    outputTokens: 5,
  });
  await runAggregation(database, NOW, DEVNET_CHAIN);
  const app = createMetricsCollector({
    chain: DEVNET_CHAIN,
    storage: createD1Storage(database),
    stats: statsReader(database, DEVNET_CHAIN),
    limiters: {
      [COLLECTOR_LIMITERS.IP]: fakeLimiter(),
      [COLLECTOR_LIMITERS.NODE]: fakeLimiter(),
      [COLLECTOR_LIMITERS.GLOBAL]: fakeLimiter(),
      [COLLECTOR_LIMITERS.READ]: fakeLimiter(),
    },
    now: () => NOW,
  });

  const response = await app.request(
    `${ORIGIN}/v1/stats/sellers/${SELLER_A}?from=${DAY}&to=${DAY}`,
  );
  const body = (await response.json()) as {
    models: {
      free: {
        decode: {
          samples: number;
          tpot: { p50Ms: number | null; p95Ms: number | null };
        };
      };
    }[];
  };
  assert.deepEqual(body.models[0]!.free.decode.samples, 1);
  assert.deepEqual(body.models[0]!.free.decode.tpot, {
    p50Ms: null,
    p95Ms: null,
    bucketsMs: TPOT,
    counts: counts(TPOT, [6000]),
  });
});
