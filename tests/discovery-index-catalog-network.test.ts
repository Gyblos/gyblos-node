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

void test('a catalog priced on another network is refused with CATALOG_NETWORK_MISMATCH', async () => {
  const harness = await indexHarness('memory', {
    network: SOLANA_NETWORKS.MAINNET,
  });
  assert.ok(harness);
  const seller = indexNode();
  await expectError(
    await harness.publish(seller.catalog(1)),
    400,
    'CATALOG_NETWORK_MISMATCH',
  );
  assert.equal(harness.entries.length, 0);
  const matching = seller.catalog(1, {
    network: SOLANA_NETWORK_CAIP2[SOLANA_NETWORKS.MAINNET],
    asset: SOLANA_PRICE_MINTS[SOLANA_NETWORKS.MAINNET][0],
  });
  assert.equal((await harness.publish(matching)).status, 201);
  assert.equal(harness.entries.length, 1);
});

void test('a devnet index refuses a catalog priced on mainnet', async () => {
  const harness = await indexHarness('memory');
  assert.ok(harness);
  const seller = indexNode();
  await expectError(
    await harness.publish(
      seller.catalog(1, {
        network: SOLANA_NETWORK_CAIP2[SOLANA_NETWORKS.MAINNET],
      }),
    ),
    400,
    'CATALOG_NETWORK_MISMATCH',
  );
});
