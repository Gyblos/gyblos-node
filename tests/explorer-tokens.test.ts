import assert from 'node:assert/strict';
import test from 'node:test';

import type { NetworkSide } from '@gyblos/explorer/collector-shape';
import { summarizeUsage } from '@gyblos/explorer/usage';

const NO_LATENCY = {
  samples: 0,
  p50Ms: null,
  p95Ms: null,
  bucketsMs: [],
  counts: [0],
};

function side(input: number, output: number): NetworkSide {
  return {
    requests: { headline: 1, bilateral: 1, sellerOnly: 0, disputed: 0 },
    outcomes: { completed: 1, failed: 0, cancelled: 0 },
    successRate: 1,
    tokens: { input, output, reasoning: 0, reasoningUnknown: 0 },
    sellerLatency: { firstToken: NO_LATENCY },
    activeSellers: 1,
    modelsServed: 1,
    buyers: null,
    withheld: true,
  };
}

const day = (
  date: string,
  free: NetworkSide | null,
  paid: NetworkSide | null,
) => ({
  day: date,
  coverage: null,
  free,
  paid,
  demand: [],
});

void test('tokens processed add input and output, each side apart', () => {
  const usage = summarizeUsage({
    days: [
      day('2026-11-16', side(20_000, 50_000), side(300, 400)),
      day('2026-11-17', side(1, 2), null),
    ],
  });
  assert.equal(usage.free.tokens, 70_003);
  assert.equal(usage.paid.tokens, 700);
});
