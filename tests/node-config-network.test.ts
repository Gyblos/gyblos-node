import assert from 'node:assert/strict';
import test from 'node:test';

import { SOLANA_CHAINS } from '@gyblos/config/chain';
import { parseNodeConfig } from '@gyblos/node/node-config';
import { resolveNodeConfig } from '@gyblos/node/node-config-resolve';

import { BASE } from './support/node-config-fixtures';

function settingsFor(network: string, env: Record<string, string> = {}) {
  const parsed = parseNodeConfig(
    BASE.replace('network = "devnet"', `network = "${network}"`),
  );
  assert.ok(parsed.ok, JSON.stringify(parsed));
  const result = resolveNodeConfig({ file: parsed.config, env });
  assert.ok(result.ok, JSON.stringify(result));
  return result.settings;
}

void test('the default RPC follows the configured network, and an explicit RPC still wins', () => {
  assert.equal(settingsFor('devnet').rpcUrl, SOLANA_CHAINS.devnet.rpcUrl);
  const mainnet = settingsFor('mainnet');
  assert.equal(mainnet.network, 'mainnet');
  assert.equal(mainnet.rpcUrl, SOLANA_CHAINS.mainnet.rpcUrl);
  assert.equal(
    settingsFor('mainnet', {
      GYBLOS_RPC_URL: 'https://mainnet.example-rpc.com/',
    }).rpcUrl,
    'https://mainnet.example-rpc.com/',
  );
});

void test('the default discovery index follows the configured network, and an explicit URL still wins', () => {
  assert.equal(
    settingsFor('devnet').discoveryUrl,
    'https://discovery.gyblos.com/v1',
  );
  assert.equal(
    settingsFor('mainnet').discoveryUrl,
    'https://discovery-mainnet.gyblos.com/v1',
  );
  assert.equal(
    settingsFor('mainnet', {
      GYBLOS_DISCOVERY_URL: 'https://index.example.com/v1',
    }).discoveryUrl,
    'https://index.example.com/v1',
  );
});
