import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

function observability(app: string): unknown {
  const path = fileURLToPath(
    new URL(`../apps/${app}/wrangler.jsonc`, import.meta.url),
  );
  const { config, error } = ts.parseConfigFileTextToJson(
    path,
    readFileSync(path, 'utf8'),
  );
  assert.equal(error, undefined, app);
  assert.ok(typeof config === 'object' && config !== null, app);
  return Reflect.get(config, 'observability');
}

void test('the discovery index, the free credits Worker, the RPC proxy and the collector keep problem logs without request logs or traces', () => {
  for (const app of [
    'discovery-index',
    'buyer-auth',
    'free-credits',
    'metrics-collector',
    'rpc-proxy',
  ])
    assert.deepEqual(
      observability(app),
      {
        enabled: true,
        logs: { invocation_logs: false },
        traces: { enabled: false },
      },
      app,
    );
});

void test('the private gateway keeps Worker request logging, traces and observability off', () => {
  assert.deepEqual(observability('gateway'), {
    enabled: false,
    logs: { invocation_logs: false },
    traces: { enabled: false },
  });
});

void test('the explorer keeps Workers logs off', () => {
  assert.deepEqual(observability('explorer'), { enabled: false });
});

void test('no Worker asks fetch to throw on a redirect, which Cloudflare refuses', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const apps = globSync('apps/*/wrangler.jsonc', { cwd: root }).map((path) =>
    path.slice(0, -'/wrangler.jsonc'.length),
  );
  assert.ok(apps.includes('apps/buyer-auth'));
  const throwing = apps
    .flatMap((app) => globSync(app + '/src/**/*.{ts,tsx}', { cwd: root }))
    .filter((file) =>
      /^\s*redirect:\s*['"]error['"]/mu.test(
        readFileSync(root + '/' + file, 'utf8'),
      ),
    );
  assert.deepEqual(throwing, []);
});
