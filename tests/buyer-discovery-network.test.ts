import assert from 'node:assert/strict';
import test from 'node:test';

import { SOLANA_DEVNET_CAIP2, SOLANA_MAINNET_CAIP2 } from '@x402/svm';

import { BUYER_SELECTION_CODES } from '@gyblos/buyer/constants';
import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';

import { discoveryRun } from './support/buyer-discovery';

void test('the default discovery index follows the request network and an unknown network has none', async () => {
  const run = await discoveryRun();
  try {
    const withNetwork = (network: string) => ({
      ...run.config,
      request: { ...run.config.request, network },
      discovery: { maxPages: 1 },
    });
    assert.equal(
      parseBuyerSelectionConfig(withNetwork(SOLANA_DEVNET_CAIP2)).discovery
        ?.baseUrl,
      'https://discovery.gyblos.com/v1',
    );
    assert.equal(
      parseBuyerSelectionConfig(withNetwork(SOLANA_MAINNET_CAIP2)).discovery
        ?.baseUrl,
      'https://discovery-mainnet.gyblos.com/v1',
    );
    assert.equal(
      parseBuyerSelectionConfig({
        ...withNetwork(SOLANA_MAINNET_CAIP2),
        discovery: { baseUrl: 'https://index.example.com/v1', maxPages: 1 },
      }).discovery?.baseUrl,
      'https://index.example.com/v1',
    );
    assert.throws(
      () => parseBuyerSelectionConfig(withNetwork('solana:unknown')),
      { code: BUYER_SELECTION_CODES.INVALID },
    );
  } finally {
    await run.wire.close();
  }
});
