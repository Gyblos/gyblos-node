import assert from 'node:assert/strict';
import test from 'node:test';

import { parseModel } from '@gyblos/explorer/collector-shape';
import { firstTextPair } from '@gyblos/explorer/usage';

const EMPTY = {
  samples: 0,
  p50Ms: null,
  p95Ms: null,
  bucketsMs: [100, 200],
  counts: [0, 0, 0],
};

function modelJson(firstText: unknown) {
  return {
    modelId: 'synthetic/model',
    variant: null,
    quantization: null,
    free: {
      requests: { headline: 2, bilateral: 2, sellerOnly: 0, disputed: 0 },
      outcomes: { completed: 2, failed: 0, cancelled: 0 },
      successRate: 1,
      tokens: { input: 1, output: 40, reasoning: 0, reasoningUnknown: 0 },
      sellerLatency: { firstToken: EMPTY, total: EMPTY },
      authorizedAtomic: null,
      sellers: null,
      observed: null,
      decode: null,
      ...(firstText === undefined ? {} : { firstText }),
      buyers: null,
      withheld: true,
    },
    paid: null,
  };
}

const FIRST_TEXT = {
  samples: 4,
  p50Ms: 1_000,
  p95Ms: 5_000,
  bucketsMs: [500, 1_000, 5_000],
  counts: [1, 1, 2, 0],
};

void test('a seller model side keeps its end-to-end time to first text, and an absent one reads as no data', () => {
  assert.deepEqual(
    parseModel(modelJson(FIRST_TEXT)).free?.firstText,
    FIRST_TEXT,
  );
  assert.equal(parseModel(modelJson(null)).free?.firstText, null);
  assert.equal(parseModel(modelJson(undefined)).free?.firstText, null);
  assert.throws(() => parseModel(modelJson({ samples: 'many' })));
});

void test('the end-to-end first token reads as median / 95th percentile, and no data as a dash', () => {
  assert.equal(
    firstTextPair(parseModel(modelJson(FIRST_TEXT)).free),
    '< 1 s / < 5 s',
  );
  assert.equal(firstTextPair(parseModel(modelJson(null)).free), '—');
  assert.equal(firstTextPair(null), '—');
});
