// Protects the per-seller decode speed (migrations/0017): time per output token and tokens per second
// from each seller-signed streamed completion, on the receipt's own clock; non-streamed answers, single
// tokens, missing first tokens, failures and disputed receipts are left out; and the public seller route
// answers p50 and p95 per model and paid flag, with null (never zero) when a side has no sample.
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

const ORIGIN = 'https://collector.test';
const TPOT = AGGREGATES.tpotBucketsMs;
const TPS = AGGREGATES.tokensPerSecondBuckets;

// Bucket counts of the samples over the edges, as the aggregate stores them (a value equal to a bound
// falls in the next bucket).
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
  // 1000 ms of decode for 20 tokens after the first: 50 ms per token, 20 tokens per second.
  insertReceipt(database, {
    receivedAt: at,
    firstTokenMs: 200,
    totalMs: 1200,
    outputTokens: 21,
  });
  // 2000 ms of decode for 10 tokens after the first: 200 ms per token, 5 tokens per second.
  insertReceipt(database, {
    receivedAt: at,
    firstTokenMs: 100,
    totalMs: 2100,
    outputTokens: 11,
  });
  // Not counted: a non-streamed answer (its first token is its total time), one output token, no
  // first token, a failure and a disputed receipt.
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
  // A paid request: 1000 ms for 10 tokens after the first, 100 ms per token, 10 tokens per second.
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

void test('the seller route answers p50 and p95 of time per token and tokens per second per model and paid flag', async () => {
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
  // Two samples, 50 and 200 ms per token: the median is the upper bound of the 50 ms bucket (100 ms),
  // the 95th percentile the upper bound of the 200 ms bucket (500 ms). Tokens per second are lower
  // bounds: the median of 5 and 20 tokens per second reads as the 5 tokens per second bucket's bound,
  // and the 95th percentile as 20.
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
      p95Min: 20,
      bucketsTokensPerSecond: TPS,
      counts: counts(TPS, [20, 5]),
    },
  });
  // No paid sample: the side is null, never zero.
  assert.equal(body.models[0]!.paid, null);
});
