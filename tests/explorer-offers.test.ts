import assert from 'node:assert/strict';
import test from 'node:test';

import type { OfferedModel } from '@gyblos/explorer/discovery';
import { modelOffers, offersByModel } from '@gyblos/explorer/offers';

const offer = (
  modelId: string,
  input: string,
  output: string,
  quantization: string | null = null,
  contextTokens = 4096,
): OfferedModel => ({
  modelId,
  variant: null,
  quantization,
  contextTokens,
  pricing: { inputAtomicPerMtok: input, outputAtomicPerMtok: output },
});

void test('offers are counted per model, a quantization being its own model', () => {
  const models = offersByModel([
    { models: [offer('m1', '0', '0'), offer('m2', '0', '0')] },
    { models: [offer('m1', '3', '4'), offer('m2', '0', '0', 'Q4')] },
  ]);
  assert.deepEqual(
    [...models.values()].map((model) => [
      model.modelId,
      model.quantization,
      model.sellers,
      model.free,
    ]),
    [
      ['m1', null, 2, 1],
      ['m2', null, 1, 1],
      ['m2', 'Q4', 1, 1],
    ],
  );
  assert.equal(offersByModel([]).size, 0);
});

void test('the lowest paid prices skip offers free on both sides and may come from different sellers', () => {
  const now = modelOffers([
    offer('m', '0', '0', null, 4096),
    offer('m', '26000', '104000', null, 32768),
    offer('m', '52000', '90000', null, 16384),
  ]);
  assert.deepEqual(now, {
    modelId: 'm',
    variant: null,
    quantization: null,
    sellers: 3,
    free: 1,
    credits: 0,
    input: { lowest: 26000n, above: true },
    output: { lowest: 90000n, above: true },
    context: 32768,
  });
  // Free input alone is still a paid offer.
  assert.deepEqual(modelOffers([offer('m', '0', '80')])?.input, {
    lowest: 0n,
    above: false,
  });
});

void test('without a paid offer the lowest prices are null', () => {
  const free = modelOffers([offer('m', '0', '0')]);
  assert.equal(free?.input, null);
  assert.equal(free?.output, null);
  assert.equal(modelOffers([]), null);
});
