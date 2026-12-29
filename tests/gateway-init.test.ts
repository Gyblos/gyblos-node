import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { parseAccounts } from '@gyblos/gateway/contract';

import { NATIVE_CAPABILITY } from './support/native-runtime';

const setup = {
  name: 'my-gateway',
  databaseId: crypto.randomUUID(),
  consoleHost: 'console.example.org',
  apiHost: 'api.example.org',
  accounts: [
    { login: 'first', id: '731' },
    { login: 'second', id: '289' },
  ],
  sellers: [
    { node: 'a'.repeat(64), id: 'example', quantization: null, variant: null },
  ],
  welcome: false,
};
function fixture(config: unknown) {
  const base = mkdtempSync(join(tmpdir(), 'gyblos-gateway-init-'));
  const file = (name: string) => join(base, name);
  const read = (name: string) => readFileSync(file(name), 'utf8');
  writeFileSync(file('gateway.private.json'), JSON.stringify(config));
  const run = () =>
    spawnSync(
      process.execPath,
      [
        '--import',
        import.meta.resolve('tsx'),
        fileURLToPath(
          new URL('../apps/gateway/scripts/init.ts', import.meta.url),
        ),
      ],
      {
        cwd: base,
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          GYBLOS_HOME: file('home'),
          GYBLOS_LAB_HOME: file('lab'),
        },
      },
    );
  return { file, read, run };
}
void test(
  'the bundled buyer stays inert on import and runs its startup checks on direct launch',
  {
    skip: process.platform === 'win32' || NATIVE_CAPABILITY.bindingSkip,
  },
  (t) => {
    const cwd = mkdtempSync(join(tmpdir(), 'gyblos-gateway-connector-'));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const app = fileURLToPath(new URL('../apps/gateway/', import.meta.url));
    symlinkSync(join(app, 'src'), join(cwd, 'src'), 'junction');
    const run = (...args: string[]) =>
      spawnSync(process.execPath, args, {
        cwd,
        encoding: 'utf8',
        timeout: 60000,
        env: {
          PATH: process.env.PATH,
          HOME: cwd,
          GYBLOS_HOME: join(cwd, 'home'),
          GYBLOS_LAB_HOME: join(cwd, 'lab'),
        },
      });
    const bundle = run(
      '--import',
      import.meta.resolve('tsx'),
      join(app, 'scripts/connector.ts'),
    );
    assert.equal(bundle.status, 0);
    const file = join(cwd, 'dist/connector/main.cjs');
    const imported = run('--require', file, '--eval', '');
    assert.equal(imported.status, 0);
    assert.doesNotMatch(imported.stderr, /GATEWAY_FAILURE/);
    const launched = run(file);
    assert.equal(launched.status, 1);
    assert.match(launched.stderr, /GATEWAY_FAILURE/);
    assert.equal(existsSync(join(cwd, 'home')), false);
  },
);

void test('self-host setup writes independent, private buyer and Worker settings once and never prints them', () => {
  const { file, read, run } = fixture(setup);
  const output = run();
  assert.equal(output.status, 0);
  const path = '.wrangler/pilot/';
  const stored = read(path + 'secrets.json');
  const { ACCOUNTS, AUTH_SECRET, BYOK_MASTER } = JSON.parse(stored);
  assert.equal(Buffer.from(BYOK_MASTER, 'base64').length, 32);
  const accounts = parseAccounts(ACCOUNTS);
  assert.equal(accounts.length, 2);
  const log = output.stdout + output.stderr;
  const compose = read(path + 'compose.json');
  const worker = JSON.parse(read('wrangler.private.jsonc'));
  assert.equal(worker.name, setup.name);
  assert.ok(worker.compatibility_flags.includes('fetch_redirect_error'));
  assert.equal(worker.d1_databases[0].database_id, setup.databaseId);
  assert.equal(worker.vars.ORIGIN, 'https://' + setup.consoleHost);
  assert.equal(worker.vars.CREDITS_ENABLED, '0');
  assert.equal(worker.vars.STRIPE_ENABLED, '0');
  assert.deepEqual(
    worker.routes.map((item: { pattern: string }) => item.pattern),
    [setup.consoleHost, setup.apiHost],
  );
  assert.equal(worker.workers_dev, false);
  assert.equal(JSON.stringify(worker).includes('secret'), false);
  assert.ok(AUTH_SECRET.length >= 32);
  assert.ok(!log.includes(AUTH_SECRET) && !log.includes(BYOK_MASTER));
  for (const account of accounts) {
    const name = 'buyer-' + account.id + '.env';
    const payload = read(path + name);
    assert.ok(payload.includes('GATEWAY_TOKEN=' + account.secret));
    assert.ok(payload.includes('GATEWAY_WELCOME=0'));
    assert.ok(!payload.includes(BYOK_MASTER) && !payload.includes(AUTH_SECRET));
    assert.ok(
      compose.includes(name) &&
        !compose.includes(account.secret) &&
        !compose.includes('ports'),
    );
    assert.ok(!log.includes(account.secret));
    for (const other of accounts)
      if (other.id !== account.id) assert.ok(!payload.includes(other.secret));
    if (process.platform !== 'win32')
      assert.equal(statSync(file(path + name)).mode & 0o777, 0o600);
  }
  assert.notEqual(run().status, 0);
  assert.equal(read(path + 'secrets.json'), stored);
});
void test('self-host setup rejects malformed destinations and duplicate accounts before creating secrets', () => {
  for (const config of [
    { ...setup, apiHost: 'user@foo.example' },
    { ...setup, accounts: [setup.accounts[0], setup.accounts[0]] },
    { ...setup, consoleHost: 'https://example.org' },
    { ...setup, sellers: [{ ...setup.sellers[0], id: 'hello\nworld' }] },
  ]) {
    const { run, file } = fixture(config);
    assert.notEqual(run().status, 0);
    assert.equal(existsSync(file('.wrangler/pilot')), false);
    assert.equal(existsSync(file('wrangler.private.jsonc')), false);
  }
});

const invited = { login: 'pooled', id: '471', managedOnly: true };
const outputFolder = '.wrangler/pilot/';
void test('managed-only invitations create Worker settings without any local buyer, Compose file or connector credential', () => {
  const config = {
    ...setup,
    accounts: [invited],
    sellers: undefined,
    welcome: undefined,
  };
  const { file, read, run } = fixture(config);
  const result = run();
  assert.equal(result.status, 0);
  assert.deepEqual(readdirSync(file(outputFolder)), ['secrets.json']);
  const { ACCOUNTS, AUTH_SECRET, BYOK_MASTER } = JSON.parse(
    read(outputFolder + 'secrets.json'),
  );
  assert.deepEqual(JSON.parse(ACCOUNTS), [invited]);
  assert.deepEqual(parseAccounts(ACCOUNTS), []);
  assert.equal(existsSync(file('wrangler.private.jsonc')), true);
  assert.ok(AUTH_SECRET.length >= 32);
  assert.equal(Buffer.from(BYOK_MASTER, 'base64').length, 32);
  const log = result.stdout + result.stderr;
  for (const value of [AUTH_SECRET, BYOK_MASTER, invited.login, ACCOUNTS])
    assert.ok(!log.includes(value));
});
void test('a mixed pilot generates connector credentials, volumes and services only for dedicated buyers', () => {
  const { file, read, run } = fixture({
    ...setup,
    accounts: [invited, ...setup.accounts],
    welcome: true,
  });
  assert.equal(run().status, 0);
  const { ACCOUNTS } = JSON.parse(read(outputFolder + 'secrets.json'));
  const buyers = parseAccounts(ACCOUNTS);
  assert.equal(buyers.length, 2);
  assert.deepEqual(JSON.parse(ACCOUNTS), [invited, ...buyers]);
  const compose = JSON.parse(read(outputFolder + 'compose.json'));
  const names = setup.accounts.map((row) => 'buyer-' + row.id);
  assert.deepEqual(Object.keys(compose.services), names);
  assert.deepEqual(Object.keys(compose.volumes), names);
  assert.equal(
    existsSync(file(outputFolder + 'buyer-' + invited.id + '.env')),
    false,
  );
  for (const row of buyers) {
    const env = read(outputFolder + 'buyer-' + row.id + '.env');
    assert.ok(env.includes('GATEWAY_TOKEN=' + row.secret));
    assert.ok(env.includes('GATEWAY_WELCOME=1'));
    const nodes = env
      .split('\n')
      .find((line) => line.startsWith('GATEWAY_FREE_NODES='));
    assert.ok(nodes);
    assert.deepEqual(
      JSON.parse(nodes.slice('GATEWAY_FREE_NODES='.length)),
      setup.sellers,
    );
  }
});
void test('setup rejects ambiguous and duplicate managed invitations before storing any files', () => {
  const mixed = [...setup.accounts, invited];
  for (const config of [
    {
      ...setup,
      accounts: [invited, { ...invited, id: '201', login: 'POOLED' }],
    },
    { ...setup, accounts: [invited, { id: invited.id, login: 'other' }] },
    { ...setup, accounts: [{ ...invited, secret: 'not-accepted' }] },
    { ...setup, accounts: [{ ...invited, managedOnly: 'true' }] },
    { ...setup, accounts: mixed, sellers: undefined },
    { ...setup, accounts: mixed, welcome: undefined },
    { ...setup, accounts: [] },
  ]) {
    const { file, run } = fixture(config);
    assert.notEqual(run().status, 0);
    assert.equal(existsSync(file(outputFolder)), false);
    assert.equal(existsSync(file('wrangler.private.jsonc')), false);
  }
});

void test('gateway pilot generation preserves login throttling and keeps optional analytics bindings separate and off', (t) => {
  for (const analyticsService of [undefined, 'gyblos-analytics-sandbox']) {
    const { file, run, read } = fixture({ ...setup, analyticsService });
    t.after(() => rmSync(file(''), { recursive: true, force: true }));
    const output = run();
    assert.equal(output.status, 0);
    const worker = JSON.parse(read('wrangler.private.jsonc'));
    assert.deepEqual(
      worker.ratelimits.map((r: { name: string }) => r.name).sort(),
      ['ANALYTICS_LIMITER', 'LOGIN_LIMITER'],
    );
    assert.equal(
      new Set(
        worker.ratelimits.map((r: { namespace_id: string }) => r.namespace_id),
      ).size,
      2,
    );
    assert.equal(worker.vars.PRODUCT_ANALYTICS, '0');
    assert.equal(worker.vars.ANALYTICS_ACCOUNTS, undefined);
    assert.deepEqual(
      worker.services,
      analyticsService
        ? [
            {
              binding: 'ANALYTICS_EVENTS',
              entrypoint: 'BrowserEvents',
              service: analyticsService,
            },
            {
              binding: 'ANALYTICS_FACTS',
              entrypoint: 'ServerFacts',
              service: analyticsService,
            },
          ]
        : undefined,
    );
  }
});
void test('credit attribution needs an explicit source and does not turn on with the service binding', (t) => {
  const { file, read, run } = fixture({
    ...setup,
    analyticsService: 'analytics-private',
    grantService: 'grants-private',
  });
  t.after(() => rmSync(file(''), { recursive: true, force: true }));
  assert.equal(run().status, 0);
  const worker = JSON.parse(read('wrangler.private.jsonc'));
  assert.equal(worker.vars.GRANT_ATTRIBUTION_FROM, undefined);
  assert.equal(worker.vars.PRODUCT_ANALYTICS, '0');
  assert.deepEqual(worker.services.at(-1), {
    binding: 'GRANT_ATTRIBUTION',
    entrypoint: 'GrantAttribution',
    service: 'grants-private',
  });
  const invalid = fixture({ ...setup, grantService: 'grants-private' });
  t.after(() => rmSync(invalid.file(''), { recursive: true, force: true }));
  assert.notEqual(invalid.run().status, 0);
});

void test('only a private analytics service can configure optional queue wakeups and collection remains disabled', (t) => {
  const analyticsQueue = 'analytics-drain';
  const f = fixture({
    ...setup,
    analyticsService: 'analytics-private',
    analyticsQueue,
  });
  t.after(() => rmSync(f.file(''), { recursive: true, force: true }));
  assert.equal(f.run().status, 0);
  const settings = JSON.parse(f.read('wrangler.private.jsonc'));
  assert.equal(settings.vars.PRODUCT_ANALYTICS, '0');
  assert.deepEqual(settings.queues.producers, [
    { binding: 'ANALYTICS_QUEUE', queue: analyticsQueue },
  ]);
  assert.equal(settings.queues.consumers[0].queue, analyticsQueue);
  assert.equal(settings.queues.consumers[0].max_concurrency, 1);
  const unset = fixture({ ...setup, analyticsQueue });
  t.after(() => rmSync(unset.file(''), { recursive: true, force: true }));
  assert.notEqual(unset.run().status, 0);
});
