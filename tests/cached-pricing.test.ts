import assert from 'node:assert/strict';
import test from 'node:test';

import { chargeV2, questionMaximumAtomic } from '@gyblos/core/pricing-v2';
import {
  CONTROL_CODES,
  PUBLIC_RECORD_LIMITS,
} from '@gyblos/protocol/constants';
import { parseTokenPricesV2 } from '@gyblos/protocol/pricing-v2';

const regular = { inputAtomicPerMtok: '300000', outputAtomicPerMtok: '400000' };
const rates = { ...regular, cachedInputAtomicPerMtok: '50000' };
const usage = { input: 7, output: 1, cachedInputTokens: 6 };
const invalid = { code: CONTROL_CODES.INVALID };

void test('a cache hit replaces full-rate input and all three components round up once', () => {
  assert.equal(chargeV2(usage, rates), 1n);
  assert.equal(chargeV2({ ...usage, cachedInputTokens: 5 }, rates), 2n);
  assert.equal(chargeV2({ ...usage, cachedInputTokens: 0 }, rates), 3n);
  assert.equal(chargeV2({ input: 7, output: 1 }, rates), 3n);
  assert.equal(questionMaximumAtomic(7, 1, rates, '100'), '3');
  assert.equal(questionMaximumAtomic(7, 1, rates, '2'), '2');
});

void test('zero-price cached input and exact u64 rates do not incur a minimum charge or precision loss', () => {
  const maximum = PUBLIC_RECORD_LIMITS.maxAtomic;
  const prices = {
    ...regular,
    inputAtomicPerMtok: maximum,
    cachedInputAtomicPerMtok: '0',
  };
  const warm = { input: 1_000_000, cachedInputTokens: 1_000_000, output: 0 };
  assert.equal(chargeV2(warm, prices), 0n);
  assert.equal(
    chargeV2(warm, { ...prices, cachedInputAtomicPerMtok: maximum }),
    BigInt(maximum),
  );
  assert.deepEqual(parseTokenPricesV2(prices), prices);
  assert.deepEqual(parseTokenPricesV2(regular), regular);
});

void test('cache rates are canonical, bounded by input and paired with valid subset counts', () => {
  for (const cachedInputAtomicPerMtok of [
    '300001',
    '01',
    '-1',
    0,
    null,
    undefined,
  ])
    assert.throws(
      () => parseTokenPricesV2({ ...regular, cachedInputAtomicPerMtok }),
      invalid,
    );
  for (const cachedInputTokens of [-1, 8, 0.5, '1', null, undefined])
    assert.throws(
      () => chargeV2({ ...usage, cachedInputTokens }, rates),
      invalid,
    );
  assert.throws(
    () => chargeV2({ ...usage, cachedInputTokens: 8 }, regular),
    invalid,
  );
});

void test('measured reads cost the full input rate without an explicit cache tariff', () => {
  for (const cachedInputTokens of [0, 1, 6, 7]) {
    const cost = chargeV2({ ...usage, cachedInputTokens }, regular);
    assert.equal(cost, chargeV2({ input: 7, output: 1 }, regular));
    assert.equal(cost, 3n);
  }
});

void test('cache usage requires the signed cache contract and the base catalog stays strict', async () => {
  const { parsePublicPricesV2, cacheUsageEnabled } =
    await import('@gyblos/protocol/pricing-v2');
  const { CACHE_USAGE_OPTION } = await import('@gyblos/protocol/constants');
  const { controlFixture } = await import('./support/control-fixture');
  const model = (await controlFixture()).catalog.models[0]!;
  assert.throws(
    () =>
      parsePublicPricesV2({ ...model.pricing, cachedInputAtomicPerMtok: '0' }),
    invalid,
  );
  assert.equal(cacheUsageEnabled({}), false);
  assert.equal(cacheUsageEnabled({ options: [CACHE_USAGE_OPTION] }), true);
});
