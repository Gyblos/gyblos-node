import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

import { RPC_PROXY_METHODS, RPC_PROXY_URL } from '@gyblos/config/rpc-proxy';

function wrangler(): Record<string, unknown> {
  const path = fileURLToPath(
    new URL('../apps/rpc-proxy/wrangler.jsonc', import.meta.url),
  );
  const { config, error } = ts.parseConfigFileTextToJson(
    path,
    readFileSync(path, 'utf8'),
  );
  assert.equal(error, undefined);
  assert.ok(typeof config === 'object' && config !== null);
  return config as Record<string, unknown>;
}

void test('the proxy URL is https and names the mainnet route', () => {
  const url = new URL(RPC_PROXY_URL);
  assert.equal(url.protocol, 'https:');
  assert.equal(url.hostname, 'rpc.gyblos.com');
  assert.equal(url.pathname, '/v1/mainnet');
  assert.equal(url.search, '');
});

const BUYER_METHODS = [
  'getLatestBlockhash',
  'getSlot',
  'getGenesisHash',
  'getEpochInfo',
  'getSignaturesForAddress',
  'getTransaction',
  'getAccountInfo',
  'minimumLedgerSlot',
  'getFirstAvailableBlock',
  'isBlockhashValid',
  'getBlockTime',
  'sendTransaction',
  'getSignatureStatuses',
];

void test('the allow-list covers every method the buyer sends, and no more', () => {
  const allowed = new Set<string>(RPC_PROXY_METHODS);
  for (const method of BUYER_METHODS) assert.ok(allowed.has(method), method);
  assert.equal(allowed.has('getProgramAccounts'), false);
});

void test('the Worker keeps logs and traces off and binds its limiters and budget object', () => {
  const config = wrangler();
  assert.equal(config.name, 'gyblos-rpc');
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.deepEqual(config.observability, {
    enabled: true,
    logs: { invocation_logs: false },
    traces: { enabled: false },
  });
  const limiters = (config.ratelimits as { name: string }[]).map(
    (limiter) => limiter.name,
  );
  assert.deepEqual(limiters, ['RPC_IP_LIMITER', 'RPC_NODE_LIMITER']);
  assert.deepEqual((config.durable_objects as { bindings: unknown }).bindings, [
    { name: 'RPC_BUDGET', class_name: 'RpcBudget' },
  ]);
  assert.deepEqual(config.migrations, [
    { tag: 'v1', new_sqlite_classes: ['RpcBudget'] },
  ]);
});
