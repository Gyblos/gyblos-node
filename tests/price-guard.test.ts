import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PRICE_GUARD_VERDICTS } from '@gyblos/core/constants';
import { priceGuard } from '@gyblos/core/price-guard';
import { CONTROL_CODES } from '@gyblos/protocol/constants';

const prices = (inputAtomicPerMtok: string, outputAtomicPerMtok: string) => ({
  inputAtomicPerMtok,
  outputAtomicPerMtok,
});

void test('identical listed and live prices are the same verdict with no change', () => {
  const result = priceGuard(prices('1000', '2000'), prices('1000', '2000'));
  assert.equal(result.verdict, PRICE_GUARD_VERDICTS.SAME);
  assert.equal(result.input.changeBasisPoints, 0);
  assert.equal(result.output.changeBasisPoints, 0);
});

void test('a rise in either price is a blocking rise with its change in basis points', () => {
  const result = priceGuard(prices('1000', '2000'), prices('1250', '2000'));
  assert.equal(result.verdict, PRICE_GUARD_VERDICTS.RISE);
  assert.deepEqual(result.input, {
    listedAtomicPerMtok: '1000',
    liveAtomicPerMtok: '1250',
    changeBasisPoints: 2500,
  });
  assert.equal(result.output.changeBasisPoints, 0);
});

void test('a rise in one price is a rise even when the other price falls', () => {
  const result = priceGuard(prices('1000', '2000'), prices('500', '2100'));
  assert.equal(result.verdict, PRICE_GUARD_VERDICTS.RISE);
  assert.equal(result.input.changeBasisPoints, -5000);
  assert.equal(result.output.changeBasisPoints, 500);
});

void test('a drop in both prices is a non-blocking drop with its change in basis points', () => {
  const result = priceGuard(prices('1000', '2000'), prices('900', '1500'));
  assert.equal(result.verdict, PRICE_GUARD_VERDICTS.DROP);
  assert.equal(result.input.changeBasisPoints, -1000);
  assert.equal(result.output.changeBasisPoints, -2500);
});

void test('a live price of zero below a positive listing is a full drop', () => {
  const result = priceGuard(prices('1000', '2000'), prices('0', '2000'));
  assert.equal(result.verdict, PRICE_GUARD_VERDICTS.DROP);
  assert.equal(result.input.changeBasisPoints, -10000);
});

void test('a price that moves from zero has no percent base and is a blocking rise', () => {
  const result = priceGuard(prices('0', '2000'), prices('5', '2000'));
  assert.equal(result.verdict, PRICE_GUARD_VERDICTS.RISE);
  assert.equal(result.input.changeBasisPoints, null);
  assert.equal(result.output.changeBasisPoints, 0);
});

void test('a zero listed price that stays zero is the same verdict with no percent base', () => {
  const result = priceGuard(prices('0', '2000'), prices('0', '2000'));
  assert.equal(result.verdict, PRICE_GUARD_VERDICTS.SAME);
  assert.equal(result.input.changeBasisPoints, null);
});

void test('percent changes round half away from zero to whole basis points', () => {
  const half = priceGuard(prices('20000', '20000'), prices('20001', '19999'));
  assert.equal(half.verdict, PRICE_GUARD_VERDICTS.RISE);
  assert.equal(half.input.changeBasisPoints, 1);
  assert.equal(half.output.changeBasisPoints, -1);
  const third = priceGuard(prices('3', '3'), prices('4', '3'));
  assert.equal(third.input.changeBasisPoints, 3333);
});

void test('a price that is not a canonical atomic amount is refused, never compared', () => {
  const refused = { name: 'ControlError', code: CONTROL_CODES.INVALID };
  assert.throws(
    () => priceGuard(prices('-1', '2000'), prices('1', '2000')),
    refused,
  );
  assert.throws(
    () => priceGuard(prices('1000', '1.5'), prices('1', '2000')),
    refused,
  );
  assert.throws(
    () => priceGuard(prices('1000', '2000'), prices('', '2000')),
    refused,
  );
});
