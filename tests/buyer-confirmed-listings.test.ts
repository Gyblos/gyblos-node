// A confirmed listing's prices persist in config.toml per seller and model, so the price guard can compare after a restart.
import assert from 'node:assert/strict';
import test from 'node:test';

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
