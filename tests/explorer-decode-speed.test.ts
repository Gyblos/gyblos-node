import assert from 'node:assert/strict';
import test from 'node:test';

import { parseModel } from '@gyblos/explorer/collector-shape';
import { perTokenText, tokensPerSecond } from '@gyblos/explorer/format';
import {
  firstTokenPair,
  tokensPerSecondPair,
  tokenTimePair,
} from '@gyblos/explorer/usage';

const BUCKETS = [5, 10, 20, 50, 100, 200, 500, 1_000, 2_000, 5_000];
const SPEED_BUCKETS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1_000];

function decodeJson(overrides: Record<string, unknown> = {}) {
  return {
    samples: 2,
    tpot: {
      p50Ms: 100,
      p95Ms: null,
      bucketsMs: BUCKETS,
      counts: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1],
    },
    tokensPerSecond: {
      p50Min: 5,
      p95Min: 20,
      bucketsTokensPerSecond: SPEED_BUCKETS,
      counts: [0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0],
    },
    ...overrides,
  };
}

function modelJson(decode: unknown) {
  return {
    modelId: 'synthetic/model',
    variant: null,
    quantization: null,
    free: {
      requests: { headline: 2, bilateral: 2, sellerOnly: 0, disputed: 0 },
      outcomes: { completed: 2, failed: 0, cancelled: 0 },
      successRate: 1,
      tokens: { input: 1, output: 40, reasoning: 0, reasoningUnknown: 0 },
      sellerLatency: {
        firstToken: {
          samples: 0,
          p50Ms: null,
          p95Ms: null,
          bucketsMs: [100, 200],
          counts: [0, 0, 0],
        },
        total: {
          samples: 0,
          p50Ms: null,
          p95Ms: null,
          bucketsMs: [100, 200],
          counts: [0, 0, 0],
        },
      },
      authorizedAtomic: null,
      sellers: 1,
      observed: null,
      decode,
      buyers: null,
      withheld: true,
    },
    paid: null,
  };
}

void test('a model side keeps its decode block, and an absent one reads as no data', () => {
  const model = parseModel(modelJson(decodeJson()));
  assert.deepEqual(model.free?.decode, {
    samples: 2,
    tpot: { p50Ms: 100, p95Ms: null, lastMs: 5_000 },
    tokensPerSecond: { p50Min: 5, p95Min: 20 },
  });
  assert.equal(parseModel(modelJson(null)).free?.decode, null);
});

void test('time per output token reads as above the last bucket when its percentile is past it', () => {
  assert.equal(perTokenText(100, 5_000), '< 100 ms');
  assert.equal(perTokenText(1_000, 5_000), '< 1 s');
  assert.equal(perTokenText(null, 5_000), '> 5 s');
});

void test('the side pairs read as median / 95th percentile, and no data as a dash', () => {
  const model = parseModel(modelJson(decodeJson()));
  assert.equal(tokenTimePair(model.free), '< 100 ms / > 5 s');
  assert.equal(
    tokensPerSecondPair(model.free),
    `${tokensPerSecond(5)} / ${tokensPerSecond(20)}`,
  );
  assert.equal(tokenTimePair(model.paid), '—');
  assert.equal(tokensPerSecondPair(null), '—');
});

void test('the seller first token shows its median and 95th percentile', () => {
  const model = parseModel(modelJson(null));
  assert.equal(firstTokenPair(model.free), '— / —');
  const firstToken = {
    samples: 4,
    p50Ms: 200,
    p95Ms: 500,
    bucketsMs: [100, 200, 500],
    counts: [1, 2, 1, 0],
  };
  const served = parseModel({
    ...modelJson(null),
    free: {
      ...modelJson(null).free,
      sellerLatency: { firstToken, total: firstToken },
    },
  });
  assert.equal(firstTokenPair(served.free), '< 200 ms / < 500 ms');
});
