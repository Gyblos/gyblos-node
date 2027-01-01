import assert from 'node:assert/strict';
import test from 'node:test';

import { parseSellerWindow } from '@gyblos/explorer/collector-shape';
import { modelRequestsFigure } from '@gyblos/explorer/seller-profile';

const DAY = '2026-11-22';
const side = (requests: number) => ({
  requests: {
    headline: requests,
    bilateral: requests,
    sellerOnly: 0,
    disputed: 0,
  },
  outcomes: { completed: requests, failed: 0, cancelled: 0 },
  successRate: 1,
  tokens: { input: 1, output: 2, reasoning: 0, reasoningUnknown: 0 },
  sellerLatency: {
    firstToken: {
      samples: 0,
      p50Ms: null,
      p95Ms: null,
      bucketsMs: [],
      counts: [],
    },
  },
});
const identity = (modelId: string, variant: string | null = null) => ({
  modelId,
  variant,
  quantization: null,
});
const counted = (value: number) => ({ value, kind: 'count' });

void test('a seller offer counts only the requests of its own model', () => {
  const stats = parseSellerWindow(
    {
      models: [
        { ...identity('model-a'), free: null, paid: side(9) },
        { ...identity('model-a', 'fast'), free: side(2), paid: side(4) },
      ],
    },
    [
      {
        start: Date.parse(DAY),
        end: Date.parse(DAY) + 86_400_000,
        coverage: 'final',
        free: side(2),
        paid: side(13),
      },
    ],
    [{ day: DAY }],
  );
  assert.deepEqual(modelRequestsFigure(stats, identity('model-a')), {
    paid: counted(9),
    free: null,
  });
  assert.deepEqual(modelRequestsFigure(stats, identity('model-a', 'fast')), {
    paid: counted(4),
    free: counted(2),
  });
  assert.deepEqual(modelRequestsFigure(stats, identity('model-b')), {
    single: counted(0),
  });
});

void test('a seller without statistics has no request count, never a zero', () => {
  assert.equal(
    modelRequestsFigure({ days: [], models: [] }, identity('model-a')),
    null,
  );
});

void test('a model missing from an incomplete list has an unknown count, never a zero', () => {
  const stats = parseSellerWindow(
    { models: [{ ...identity('model-a'), free: null, paid: side(9) }] },
    [
      {
        start: Date.parse(DAY),
        end: Date.parse(DAY) + 86_400_000,
        coverage: 'final',
        free: null,
        paid: side(10),
      },
    ],
    [{ day: DAY }],
  );
  assert.equal(modelRequestsFigure(stats, identity('model-b')), null);
  assert.deepEqual(modelRequestsFigure(stats, identity('model-a')), {
    paid: counted(9),
    free: null,
  });
});
