import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

import { SOLANA_NETWORKS } from '@gyblos/config/network';
import {
  DISCOVERY_DB_BINDING,
  DISCOVERY_LIMITERS,
  DISCOVERY_NETWORK_BINDING,
} from '@gyblos/discovery-index/constants';

function record(value: unknown, label: string): Record<string, unknown> {
  assert.ok(typeof value === 'object' && value !== null, label);
  return Object.fromEntries(Object.entries(value));
}

function wranglerConfig() {
  const path = fileURLToPath(
    new URL('../apps/discovery-index/wrangler.jsonc', import.meta.url),
  );
  const { config, error } = ts.parseConfigFileTextToJson(
    path,
    readFileSync(path, 'utf8'),
  );
  assert.equal(error, undefined);
  return record(config, 'wrangler.jsonc');
}

function limits(value: unknown) {
  assert.ok(Array.isArray(value));
  return value.map((entry: unknown) => {
    const limiter = record(entry, 'ratelimit');
    return {
      name: limiter.name,
      namespace: limiter.namespace_id,
      simple: limiter.simple,
    };
  });
}

void test('the mainnet wrangler env is its own Worker, D1, limiters and domain on the mainnet registry', () => {
  const config = wranglerConfig();
  const mainnet = record(
    record(config.env, 'env').mainnet,
    'env.mainnet',
  );
  assert.equal(mainnet.name, 'gyblos-discovery-mainnet');
  assert.notEqual(mainnet.name, config.name);
  assert.deepEqual(mainnet.vars, {
    [DISCOVERY_NETWORK_BINDING]: SOLANA_NETWORKS.MAINNET,
  });
  assert.deepEqual(mainnet.d1_databases, [
    {
      binding: DISCOVERY_DB_BINDING,
      database_name: 'gyblos-discovery-mainnet',
      database_id: '23789b26-ed7e-4bc1-9c8e-50cd201f3bc5',
      migrations_dir: 'migrations',
    },
  ]);
  assert.deepEqual(mainnet.routes, [
    { pattern: 'discovery-mainnet.gyblos.com', custom_domain: true },
  ]);
  const devnetLimits = limits(config.ratelimits);
  const mainnetLimits = limits(mainnet.ratelimits);
  assert.deepEqual(
    mainnetLimits.map(({ name }) => name).sort(),
    Object.values(DISCOVERY_LIMITERS).sort(),
  );
  assert.deepEqual(
    mainnetLimits.map(({ name, simple }) => ({ name, simple })),
    devnetLimits.map(({ name, simple }) => ({ name, simple })),
  );
  const namespaces = [...devnetLimits, ...mainnetLimits].map(
    ({ namespace }) => namespace,
  );
  assert.equal(new Set(namespaces).size, namespaces.length);
});

void test('the top-level devnet Worker keeps its name, D1 and domain and reads devnet by default', () => {
  const config = wranglerConfig();
  assert.equal(config.name, 'gyblos-discovery');
  assert.equal(config.vars, undefined);
  assert.deepEqual(config.routes, [
    { pattern: 'discovery.gyblos.com', custom_domain: true },
  ]);
  const [database] = [config.d1_databases].flat();
  assert.equal(record(database, 'd1').database_name, 'gyblos-discovery');
});
