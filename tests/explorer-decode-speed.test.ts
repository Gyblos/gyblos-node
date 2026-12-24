import assert from 'node:assert/strict';
import test from 'node:test';

import { parseModel } from '@gyblos/explorer/collector-shape';
import { figureLabel, speedFigure } from '@gyblos/explorer/figures';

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
      p5Min: 20,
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
  assert.deepEqual(model.free?.decode, { tokensPerSecond: { p50Min: 5 } });
  assert.equal(parseModel(modelJson(null)).free?.decode, null);
});

void test('generation speed reads as the lower bound of its bucket, the first bucket as below it, none as no data', () => {
  assert.equal(figureLabel(speedFigure(20)), '≥ 20');
  assert.equal(figureLabel(speedFigure(1000)), '≥ 1,000');
  assert.equal(figureLabel(speedFigure(0)), '< 1');
  assert.equal(figureLabel(speedFigure(null)), '–');
});
