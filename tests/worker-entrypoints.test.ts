import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

import { PRODUCT_ENTRYPOINTS } from '../tooling/boundaries/reachability';

const WORKER_APPS = [
  'analytics',
  'analytics-admin',
  'buyer-auth',
  'discovery-index',
  'free-credits',
  'gateway',
  'metrics-collector',
  'rpc-proxy',
] as const;

function workerMain(app: string): unknown {
  const path = fileURLToPath(
    new URL(`../apps/${app}/wrangler.jsonc`, import.meta.url),
  );
  const { config, error } = ts.parseConfigFileTextToJson(
    path,
    readFileSync(path, 'utf8'),
  );
  assert.equal(error, undefined, app);
  assert.ok(typeof config === 'object' && config !== null, app);
  return Reflect.get(config, 'main');
}

void test('every Worker app entry is a declared product entrypoint, so the reachability gate sees it', () => {
  const entrypoints: readonly string[] = PRODUCT_ENTRYPOINTS;
  for (const app of WORKER_APPS) {
    const main = workerMain(app);
    assert.equal(typeof main, 'string', app);
    const source = `apps/${app}/${String(main).replace(/^\.\//, '')}`;
    assert.ok(entrypoints.includes(source), source);
  }
});
