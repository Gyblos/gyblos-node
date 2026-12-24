import assert from 'node:assert/strict';
import { test } from 'node:test';

import { pickMaximumAtomic } from '@gyblos/buyer/session-requirements';
import { chargeV2 } from '@gyblos/core/pricing-v2';
import { withBatchOutputLimit } from '@gyblos/protocol/batch-channel';
import { parseBuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import { MODEL_IDS, REASONING_LEVELS } from '@gyblos/protocol/constants';

const SAVED_CEILINGS = {
  inputAtomicPerMtok: '500000',
  outputAtomicPerMtok: '2000000',
};
const LISTED = {
  inputAtomicPerMtok: '3744000',
  outputAtomicPerMtok: '18720000',
};
const NOW = Date.parse('2026-12-16T12:00:00Z');

function request(maxAtomic = '1000000') {
  return {
    maxAtomic,
    maxTokens: 64,
    reasoning: REASONING_LEVELS.OFF,
    priceCeilings: SAVED_CEILINGS,
  };
}

function choice() {
  return parseBuyerSellerChoice(
    {
      owner: '11111111111111111111111111111111',
      nodeId: 'a'.repeat(64),
      modelId: MODEL_IDS.LLAMA_3_3_70B,
      variant: null,
      quantization: null,
      contextTokens: 2048,
      expiresAt: NOW + 60_000,
      ...LISTED,
    },
    NOW,
  );
}

void test('a chosen seller priced above the saved ceilings is picked at its own listing, not the saved ceilings', () => {
  assert.equal(
    pickMaximumAtomic(request(), choice()),
    String(chargeV2({ input: 1, output: 64 }, LISTED)),
  );
  assert.equal(pickMaximumAtomic(request(), choice()), '1202');
});

void test('without a listing the saved ceilings price the smallest question', () => {
  assert.equal(
    pickMaximumAtomic(request()),
    String(chargeV2({ input: 1, output: 64 }, SAVED_CEILINGS)),
  );
  assert.equal(pickMaximumAtomic(request()), '129');
});

void test('the pick is never above the configured maximum', () => {
  assert.equal(pickMaximumAtomic(request('100'), choice()), '100');
});

void test('a request with reasoning is picked at the same maximum as one without', () => {
  const reasoned = { ...request(), reasoning: REASONING_LEVELS.LOW };
  assert.equal(pickMaximumAtomic(reasoned, choice()), '1202');
});

void test('a free request keeps the zero maximum', () => {
  assert.equal(pickMaximumAtomic(request('0'), choice()), '0');
});

void test('the pick prices no more output than the paid path serves', () => {
  assert.equal(
    pickMaximumAtomic({ ...request(), maxTokens: 32768 }, choice()),
    String(
      chargeV2(
        {
          input: 1,
          output: withBatchOutputLimit({ maxTokens: 32768 }).maxTokens,
        },
        LISTED,
      ),
    ),
  );
});
