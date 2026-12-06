import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MAINNET_USDC,
  SOLANA_NETWORK_CAIP2,
  SOLANA_NETWORKS,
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
    await harness.publish(
      seller.catalog(1, {
        network: SOLANA_NETWORK_CAIP2[SOLANA_NETWORKS.DEVNET],
        asset: '11111111111111111111111111111111',
      }),
    ),
    400,
    'CATALOG_NETWORK_MISMATCH',
  );
  await expectError(
    await harness.publish(priced(1, '11111111111111111111111111111111')),
    400,
    'CATALOG_ASSET_MISMATCH',
  );
  assert.equal(harness.entries.length, 0);
  const accepted = await harness.publish(priced(1, MAINNET_USDC));
  assert.equal(accepted.status, 201);
  assert.equal(harness.entries.length, 1);
});

void test('every offer of a catalog must be priced in the accepted mint', async () => {
  const harness = await indexHarness('memory', {
    network: SOLANA_NETWORKS.MAINNET,
  });
  assert.ok(harness);
  const seller = indexNode();
  const mainnet = SOLANA_NETWORK_CAIP2[SOLANA_NETWORKS.MAINNET];
  const priced = (sequence: number, assets: string[]) =>
    seller.catalog(sequence, {
      models: ['qwen3-0.6b', 'qwen3-1.7b'],
      network: mainnet,
      assets,
    });
  await expectError(
    await harness.publish(
      priced(1, [MAINNET_USDC, '11111111111111111111111111111111']),
    ),
    400,
    'CATALOG_ASSET_MISMATCH',
  );
  assert.equal(harness.entries.length, 0);
  const both = await harness.publish(priced(1, [MAINNET_USDC, MAINNET_USDC]));
  assert.equal(both.status, 201);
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
