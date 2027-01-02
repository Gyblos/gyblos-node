import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

function configFor(app: string): object {
  const path = fileURLToPath(
    new URL(`../apps/${app}/wrangler.jsonc`, import.meta.url),
  );
  const { config, error } = ts.parseConfigFileTextToJson(
    path,
    readFileSync(path, 'utf8'),
  );
  assert.equal(error, undefined, app);
  assert.ok(typeof config === 'object' && config !== null, app);
  return config;
}

function observability(app: string): unknown {
  return Reflect.get(configFor(app), 'observability');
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

function supportsRejection(date: unknown, flags: unknown) {
  const enabled = Array.isArray(flags) ? flags : [];
  return (
    !enabled.includes('no_fetch_redirect_error') &&
    (enabled.includes('fetch_redirect_error') ||
      (typeof date === 'string' && date >= '2026-12-22'))
  );
}

void test('Workers must support redirect rejection before using it', () => {
  assert.equal(supportsRejection('2026-12-21', []), false);
  assert.equal(supportsRejection('2026-12-22', []), true);
  assert.equal(
    supportsRejection('2026-12-22', ['no_fetch_redirect_error']),
    false,
  );
  assert.equal(supportsRejection('2026-11-01', ['fetch_redirect_error']), true);
  const root = fileURLToPath(new URL('..', import.meta.url));
  const apps = globSync('apps/*/wrangler.jsonc', { cwd: root }).map((path) =>
    path.slice(0, -'/wrangler.jsonc'.length),
  );
  assert.ok(apps.includes('apps/buyer-auth'));
  const throwing = apps
    .filter((app) => {
      const config = configFor(app.slice('apps/'.length));
      return !supportsRejection(
        Reflect.get(config, 'compatibility_date'),
        Reflect.get(config, 'compatibility_flags'),
      );
    })
    .flatMap((app) => globSync(app + '/src/**/*.{ts,tsx}', { cwd: root }))
    .filter((file) =>
      /(?:^|[,{])\s*redirect:\s*['"]error['"]/mu.test(
        readFileSync(root + '/' + file, 'utf8'),
      ),
    );
  assert.deepEqual(throwing, []);
});

void test('private analytics defaults to no public routes, logs or collection', () => {
  const config = configFor('analytics');
  for (const key of ['routes', 'route'])
    assert.equal(Reflect.get(config, key), undefined);
  for (const key of ['workers_dev', 'preview_urls'])
    assert.equal(Reflect.get(config, key), false);
  assert.deepEqual(Reflect.get(config, 'vars'), {
    ANALYTICS_ENABLED: '0',
    LANDING_ENABLED: '0',
  });
  assert.deepEqual(observability('analytics'), observability('gateway'));
});
