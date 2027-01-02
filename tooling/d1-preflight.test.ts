import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { test } from 'node:test';

function history(app: string) {
  return readdirSync(`apps/${app}/migrations`)
    .filter((file) => file.endsWith('.sql'))
    .sort();
}

function check(app: string, input: string) {
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'tooling/d1-migrations.ts', 'preflight', `apps/${app}`],
    { input, encoding: 'utf8' },
  );
  assert.ifError(result.error);
  return result;
}

void test('D1 preflight lists only the remaining files for each supported history', () => {
  for (const [app, last] of [
    ['gateway', '0004_gateway_cohorts.sql'],
    ['free-credits', '0002_welcome_expiry.sql'],
    ['discovery-index', '0015_open-registrations.sql'],
    ['metrics-collector', '0020_chain_read_to.sql'],
  ] as const) {
    const all = history(app);
    const count = all.indexOf(last) + 1;
    assert.ok(count > 0);
    const result = check(app, JSON.stringify(all.slice(0, count)));
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stdout.trim().split(/\r?\n/), all.slice(count));
  }
});

void test('D1 preflight distinguishes a current history from a new database', () => {
  const files = history('gateway');
  const empty = check('gateway', '[]');
  assert.equal(empty.status, 0);
  assert.deepEqual(empty.stdout.trim().split(/\r?\n/), files);
  const current = check('gateway', JSON.stringify(files));
  assert.equal(current.status, 0);
  assert.equal(current.stdout, '');
});

void test('D1 preflight appends analytics after cache rates and BYOK operation IDs', () => {
  for (const [app, last, next] of [
    [
      'gateway',
      '0008_gateway_byok_operation.sql',
      '0009_gateway_analytics.sql',
    ],
    ['free-credits', '0003_cache_input_rate.sql', '0004_credit_analytics.sql'],
  ] as const) {
    const all = history(app);
    const count = all.indexOf(last) + 1;
    assert.ok(count > 0);
    const result = check(app, JSON.stringify(all.slice(0, count)));
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim().split(/\r?\n/)[0], next);
  }
});

void test('D1 preflight stops before suggesting SQL for divergent pilot or legacy histories', () => {
  const credits = history('free-credits').slice(0, 3);
  const discovery = history('discovery-index').slice(0, 15);
  for (const [app, applied] of [
    [
      'gateway',
      [...history('gateway').slice(0, 5), '0005_inference_timings.sql'],
    ],
    ['free-credits', [...credits, '0003_credit_usage_totals.sql']],
    [
      'free-credits',
      [
        ...credits,
        '0003_credit_usage_totals.sql',
        '0004_promotion_reservations.sql',
        '0005_cache_input_rate.sql',
      ],
    ],
    ['discovery-index', [...discovery, '0016_cache_input_rate.sql']],
    ['free-credits', credits.slice(0, 2)],
    ['free-credits', [...credits, ...credits]],
    ['gateway', history('gateway').slice(1)],
  ] as const) {
    const result = check(app, JSON.stringify(applied));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Stop/);
    assert.equal(result.stdout, '');
  }
});

void test('D1 preflight stops on malformed or non-list input without printing it', () => {
  for (const input of [
    'private-canary',
    '{"name":"private-canary"}',
    '[null]',
  ]) {
    const result = check('gateway', input);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Stop/);
    assert.doesNotMatch(result.stderr, /private-canary/);
    assert.equal(result.stdout, '');
  }
});

void test('Discovery requires coordinated upgrades through open registrations for existing databases', () => {
  const files = history('discovery-index');
  const count = files.indexOf('0015_open-registrations.sql') + 1;
  assert.ok(count > 2);
  for (const end of [1, count - 2, count - 1]) {
    const result = check(
      'discovery-index',
      JSON.stringify(files.slice(0, end)),
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Stop/);
    assert.equal(result.stdout, '');
  }
  for (const end of [0, count, count + 1, files.length]) {
    const result = check(
      'discovery-index',
      JSON.stringify(files.slice(0, end)),
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), files.slice(end).join('\n'));
  }
});

void test('Discovery accepts its two 0017 migrations in either applied order', () => {
  const files = history('discovery-index');
  const routes = '0017_seller_https_routes.sql';
  const renewals = '0017_catalog_renewals.sql';
  const earlier = files.slice(0, files.indexOf(renewals));
  const later = files.filter((file) => file > routes);
  for (const [first, second] of [
    [routes, renewals],
    [renewals, routes],
  ] as const)
    for (const [applied, pending] of [
      [[first], [second, ...later]],
      [[first, second], later],
    ] as const) {
      const result = check(
        'discovery-index',
        JSON.stringify([...earlier, ...applied]),
      );
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout.trim(), pending.join('\n'));
    }
  for (const applied of [
    [routes, routes],
    [routes, '0018_catalog_renewals.sql'],
  ]) {
    const result = check(
      'discovery-index',
      JSON.stringify([...earlier, ...applied]),
    );
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
  }
});
