import assert from 'node:assert/strict';
import test from 'node:test';

import { DISPLAY } from '@gyblos/explorer/constants';
import { modelNow } from '@gyblos/explorer/model-page';

const offer = (input: string, output: string, contextTokens = 8192) => ({
  modelId: 'qwen3-0.6b',
  variant: null,
  quantization: 'Q4_K_M',
  contextTokens,
  pricing: { inputAtomicPerMtok: input, outputAtomicPerMtok: output },
});
const seller = (nodeId: string, weekUptime: number | null) => ({
  nodeId,
  owner: 'owner',
  uptime:
    weekUptime === null
      ? null
      : {
          firstSeenAt: 1,
          readAt: 1,
          windows: [{ days: DISPLAY.weekWindow, ratio: weekUptime }],
        },
  models: [],
});

void test('the now summary counts sellers, free and paid offers, lowest prices, context and uptime', () => {
  const now = modelNow([
    { seller: seller('a', 1), offer: offer('0', '0', 4096) },
    { seller: seller('b', 0.5), offer: offer('26000', '104000', 16384) },
    { seller: seller('c', null), offer: offer('52000', '90000', 32768) },
  ]);
  assert.deepEqual(now, {
    sellers: 3,
    free: 1,
    paid: 2,
    minInput: 26000n,
    minOutput: 90000n,
    context: 32768,
    weekUptime: 0.75,
  });
  assert.deepEqual(modelNow([]), {
    sellers: 0,
    free: 0,
    paid: 0,
    minInput: null,
    minOutput: null,
    context: 0,
    weekUptime: null,
  });
});
