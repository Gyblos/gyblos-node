import assert from 'node:assert/strict';
import test from 'node:test';

import { BUYER_SELECTION } from '@gyblos/buyer/constants';
import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';
import { parseBuyerConfigToml } from '@gyblos/node/buyer-config-toml';
import { buildBuyerInit } from '@gyblos/node/buyer-init';

import { answers, owner, sellerNodeId } from './support/buyer-init';

const LISTING = {
  owner,
  nodeId: sellerNodeId,
  modelId: 'qwen3-0.6b',
  inputAtomicPerMtok: '500000',
  outputAtomicPerMtok: '1500000',
};

void test('confirmed listing prices round-trip through config.toml per seller and model', () => {
  const text = serializeBuyerConfigDocument({
    ...buildBuyerInit(answers()),
    confirmedListings: [LISTING],
  });
  assert.match(text, /^\[\[confirmed_listings\]\]$/m);
  assert.match(text, /input_usdc_per_mtok = "0\.5"/);
  assert.match(text, /output_usdc_per_mtok = "1\.5"/);
  const parsed = parseBuyerSelectionConfig(parseBuyerConfigToml(text));
  assert.deepEqual(parsed.confirmedListings, [LISTING]);
});

void test('a confirmed listing whose price is not a USDC amount is refused', () => {
  const text = serializeBuyerConfigDocument({
    ...buildBuyerInit(answers()),
    confirmedListings: [LISTING],
  }).replace('input_usdc_per_mtok = "0.5"', 'input_usdc_per_mtok = "lots"');
  assert.throws(() => parseBuyerSelectionConfig(parseBuyerConfigToml(text)), {
    name: 'BuyerConfigTomlError',
  });
});

void test('two confirmed listings for the same owner, seller and model are refused', () => {
  const text = serializeBuyerConfigDocument({
    ...buildBuyerInit(answers()),
    confirmedListings: [LISTING, { ...LISTING, inputAtomicPerMtok: '600000' }],
  });
  assert.throws(() => parseBuyerConfigToml(text), {
    name: 'BuyerConfigTomlError',
  });
});

void test('a config.toml with more confirmed listings than the bound is refused before its rows are read', () => {
  const rows = Array.from(
    { length: BUYER_SELECTION.maxConfirmedListings + 1 },
    (_, index) => ({
      ...LISTING,
      nodeId: index.toString(16).padStart(64, '0'),
    }),
  );
  const text = serializeBuyerConfigDocument({
    ...buildBuyerInit(answers()),
    confirmedListings: rows,
  });
  assert.throws(() => parseBuyerConfigToml(text), {
    name: 'BuyerConfigTomlError',
  });
});
