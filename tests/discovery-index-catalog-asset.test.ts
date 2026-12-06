import assert from 'node:assert/strict';
import test from 'node:test';

import {
  SOLANA_NETWORK_CAIP2,
  SOLANA_NETWORKS,
  SOLANA_PRICE_MINTS,
} from '@gyblos/config/network';

import {
  expectError,
  indexHarness,
  indexNode,
} from './support/discovery-index-fixture';

void test('a catalog priced in another mint is refused with CATALOG_ASSET_MISMATCH', async () => {
  const harness = await indexHarness('memory', {
    network: SOLANA_NETWORKS.MAINNET,
  });
  assert.ok(harness);
  const seller = indexNode();
  const priced = (sequence: number, asset: string) =>
    seller.catalog(sequence, {
      network: SOLANA_NETWORK_CAIP2[SOLANA_NETWORKS.MAINNET],
      asset,
    });
  await expectError(
    await harness.publish(priced(1, '11111111111111111111111111111111')),
    400,
    'CATALOG_ASSET_MISMATCH',
  );
  assert.equal(harness.entries.length, 0);
  const accepted = await harness.publish(
    priced(1, SOLANA_PRICE_MINTS[SOLANA_NETWORKS.MAINNET][0]),
  );
  assert.equal(accepted.status, 201);
  assert.equal(harness.entries.length, 1);
});

void test('a devnet index accepts a catalog priced in any mint', async () => {
  const harness = await indexHarness('memory');
  assert.ok(harness);
  const seller = indexNode();
  const stored = await harness.publish(
    seller.catalog(1, { asset: '11111111111111111111111111111111' }),
  );
  assert.equal(stored.status, 201);
});
