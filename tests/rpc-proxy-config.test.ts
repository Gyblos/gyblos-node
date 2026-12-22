import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  COMPUTE_BUDGET_PROGRAM_ADDRESS,
  MEMO_PROGRAM_ADDRESS,
} from '@x402/svm';
import ts from 'typescript';
import { UPTO_PROGRAM } from 'x402-upto-metered';

import {
  RPC_PROXY_METHODS,
  RPC_PROXY_PAYMENT_PROGRAMS,
  RPC_PROXY_URL,
} from '@gyblos/config/rpc-proxy';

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

void test('the payment programs the proxy relays are the ones the payment SDKs call', () => {
  assert.deepEqual(RPC_PROXY_PAYMENT_PROGRAMS, {
    paymentChannels: UPTO_PROGRAM.id,
    computeBudget: COMPUTE_BUDGET_PROGRAM_ADDRESS,
    memo: MEMO_PROGRAM_ADDRESS,
    associatedToken: ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  });
});

void test('the daily caps follow ADR 0032: US$0.30 a day at the most expensive call', () => {
  const usdPerCall = (40 * 0.45) / 1_000_000;
  const vars = wrangler().vars as Record<string, string>;
  assert.equal(Number(vars.RPC_DAILY_CAP), Math.floor(0.3 / usdPerCall));
  assert.equal(vars.RPC_ACCOUNT_DAILY_CAP, '2000');
  const limits = (
    wrangler().ratelimits as { name: string; simple: unknown }[]
  ).map(({ name, simple }) => [name, simple]);
  assert.deepEqual(limits, [
    ['RPC_IP_LIMITER', { limit: 300, period: 60 }],
    ['RPC_NODE_LIMITER', { limit: 120, period: 60 }],
  ]);
});
