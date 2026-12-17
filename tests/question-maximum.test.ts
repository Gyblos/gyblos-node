import assert from 'node:assert/strict';
import { test } from 'node:test';

import { chargeV2, questionMaximumAtomic } from '@gyblos/core/pricing-v2';

const PRICES = {
  inputAtomicPerMtok: '1000000',
  outputAtomicPerMtok: '2000000',
};
const ONE_USDC = '1000000';

void test('the question maximum is what the most input and the maximum output cost at the listed prices', () => {
  assert.equal(
    questionMaximumAtomic(10, 64, PRICES, ONE_USDC),
    String(chargeV2({ input: 10, output: 64 }, PRICES)),
  );
});

void test('the question maximum is never above the configured ceiling', () => {
  assert.equal(
    questionMaximumAtomic(1_000_000, 4096, PRICES, ONE_USDC),
    ONE_USDC,
  );
});

void test('an empty input is priced as one input token, so the bound never falls under the smallest bill', () => {
  assert.equal(
    questionMaximumAtomic(0, 1, PRICES, ONE_USDC),
    String(chargeV2({ input: 1, output: 1 }, PRICES)),
  );
});

void test('a bound the counts cannot price falls back to the ceiling', () => {
  assert.equal(
    questionMaximumAtomic(
      10,
      64,
      { inputAtomicPerMtok: '-1', outputAtomicPerMtok: '2000000' },
      ONE_USDC,
    ),
    ONE_USDC,
  );
});

void test('every bill up to the counted input and maxTokens output is at most the question maximum', () => {
  const bound = BigInt(questionMaximumAtomic(37, 64, PRICES, ONE_USDC));
  for (const input of [1, 20, 37])
    for (const output of [0, 1, 33, 64])
      assert.ok(chargeV2({ input, output }, PRICES) <= bound);
});
