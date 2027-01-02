import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import { parseAccounts } from '@gyblos/gateway/contract';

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
function fixture(t: TestContext, config: unknown) {
  const base = mkdtempSync(join(tmpdir(), 'gyblos-gateway-init-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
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
void test('self-host setup writes independent, private buyer and Worker settings once and never prints them', (t) => {
  const { file, read, run } = fixture(t, setup);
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
  assert.ok(worker.compatibility_flags.includes('enable_request_signal'));
  assert.equal(worker.d1_databases[0].database_id, setup.databaseId);
  assert.equal(worker.vars.ORIGIN, 'https://' + setup.consoleHost);
  assert.equal(worker.vars.OPEN_SIGNUP, '0');
  assert.equal(JSON.parse(stored).SHARED_BUYERS, undefined);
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
void test('self-host setup rejects malformed destinations and duplicate accounts before creating secrets', (t) => {
  for (const config of [
    { ...setup, apiHost: 'user@foo.example' },
    { ...setup, accounts: [setup.accounts[0], setup.accounts[0]] },
    { ...setup, consoleHost: 'https://example.org' },
    { ...setup, sellers: [{ ...setup.sellers[0], id: 'hello\nworld' }] },
  ]) {
    const { run, file } = fixture(t, config);
    assert.notEqual(run().status, 0);
    assert.equal(existsSync(file('.wrangler/pilot')), false);
    assert.equal(existsSync(file('wrangler.private.jsonc')), false);
  }
});

const invited = { login: 'pooled', id: '471', managedOnly: true };
const outputFolder = '.wrangler/pilot/';
void test('managed-only invitations create Worker settings without any local buyer, Compose file or connector credential', (t) => {
  const config = {
    ...setup,
    accounts: [invited],
    sellers: undefined,
    welcome: undefined,
  };
  const { file, read, run } = fixture(t, config);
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
void test('a mixed pilot generates connector credentials, volumes and services only for dedicated buyers', (t) => {
  const { file, read, run } = fixture(t, {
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
void test('setup rejects ambiguous and duplicate managed invitations before storing any files', (t) => {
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
    const { file, run } = fixture(t, config);
    assert.notEqual(run().status, 0);
    assert.equal(existsSync(file(outputFolder)), false);
    assert.equal(existsSync(file('wrangler.private.jsonc')), false);
  }
});

const shared = {
  ...setup,
  accounts: [],
  sharedBuyers: [
    { id: 'free-a', operatorId: '123456789123456789' },
    { id: 'free-b2', operatorId: '987654321987654321' },
  ],
  sellers: [...setup.sellers, { ...setup.sellers[0], id: 'second' }],
  welcome: undefined,
};
void test('open signup provisions shared free buyers with isolated operator volumes and credentials', (t) => {
  const { file, read, run } = fixture(t, shared);
  const output = run();
  assert.equal(output.status, 0);
  const worker = read('wrangler.private.jsonc');
  const { vars } = JSON.parse(worker);
  assert.equal(vars.OPEN_SIGNUP, '1');
  assert.equal(vars.CREDITS_ENABLED, '0');
  assert.equal(vars.STRIPE_ENABLED, '0');
  const compose = read(outputFolder + 'compose.json');
  const { services, volumes } = JSON.parse(compose);
  const { ACCOUNTS, SHARED_BUYERS } = JSON.parse(
    read(outputFolder + 'secrets.json'),
  );
  assert.deepEqual(JSON.parse(ACCOUNTS), []);
  const slots: { id: string; secret: string; models: string[] }[] =
    JSON.parse(SHARED_BUYERS);
  assert.equal(slots.length, 2);
  assert.equal(new Set(slots.map((row) => row.secret)).size, slots.length);
  for (const [index, slot] of slots.entries()) {
    const expected = shared.sharedBuyers[index];
    assert.ok(expected);
    const { id, operatorId } = expected;
    assert.deepEqual(Object.keys(slot).sort(), ['id', 'models', 'secret']);
    assert.equal(slot.id, id);
    assert.deepEqual(
      slot.models,
      shared.sellers.map((row) => row.id),
    );
    const service = 'buyer-' + id;
    const name = service + '.env';
    assert.deepEqual(services[service].env_file, ['./' + name]);
    assert.deepEqual(services[service].volumes, [service + ':/data']);
    assert.ok(Object.hasOwn(volumes, service));
    const payload = read(outputFolder + name);
    const env = parseEnv(payload);
    assert.equal(env.GATEWAY_ACCOUNT, id);
    assert.equal(env.GATEWAY_OPERATOR_ID, operatorId);
    assert.equal(env.GATEWAY_ORIGIN, vars.ORIGIN);
    assert.equal(env.GATEWAY_WELCOME, '0');
    assert.equal(env.GATEWAY_SHARED_PROMOTIONS, undefined);
    assert.deepEqual(JSON.parse(env.GATEWAY_FREE_NODES ?? ''), shared.sellers);
    assert.ok(slot.secret.length >= 32 && env.GATEWAY_TOKEN === slot.secret);
    for (const other of slots)
      if (other.id !== id) assert.ok(!payload.includes(other.secret));
    const visible = output.stdout + output.stderr + compose + worker;
    assert.ok(!visible.includes(slot.secret) && !visible.includes(operatorId));
    if (process.platform !== 'win32')
      assert.equal(statSync(file(outputFolder + name)).mode & 0o777, 0o600);
  }
});

const buyerNode = 'b'.repeat(64);
const promotions = WELCOME_NODES.slice(0, 2).map(({ id }) => id);
const promoted = { ...shared.sharedBuyers[0], buyerNode, promotions };
void test('campaign-only signup requires an explicit promotion on every slot and leaves customer billing off', (t) => {
  const plan = { ...shared, sellers: [], sharedBuyers: [promoted] };
  const { read, run } = fixture(t, plan);
  assert.equal(run().status, 0);
  const settings = JSON.parse(read(outputFolder + 'secrets.json'));
  const [slot] = JSON.parse(settings.SHARED_BUYERS);
  assert.deepEqual(slot.models, []);
  assert.deepEqual(slot.promotions, promotions);
  assert.equal(slot.buyerNode, buyerNode);
  assert.equal(settings.PROMOTION_SIGNING_KEY, undefined);
  const host = parseEnv(read(outputFolder + 'buyer-' + promoted.id + '.env'));
  assert.equal(host.GATEWAY_FREE_NODES, '[]');
  assert.equal(host.GATEWAY_WELCOME, '0');
  assert.equal(host.GATEWAY_SHARED_PROMOTIONS, '1');
  const { vars } = JSON.parse(read('wrangler.private.jsonc'));
  assert.equal(vars.CREDITS_ENABLED, '0');
  assert.equal(vars.STRIPE_ENABLED, '0');
  assert.equal(vars.OPEN_SIGNUP, '1');
  const incomplete = fixture(t, {
    ...plan,
    sharedBuyers: [promoted, shared.sharedBuyers[1]],
  });
  assert.equal(incomplete.run().status, 1);
  assert.equal(existsSync(incomplete.file(outputFolder)), false);
});

void test('shared promotions only enable the selected buyer and keep free models separate', (t) => {
  const sharedBuyers = [promoted, shared.sharedBuyers[1]];
  const { read, run } = fixture(t, { ...setup, sharedBuyers });
  assert.equal(run().status, 0);
  const settings = JSON.parse(read(outputFolder + 'secrets.json'));
  assert.equal(settings.PROMOTION_SIGNING_KEY, undefined);
  const [enabled, free] = JSON.parse(settings.SHARED_BUYERS);
  assert.equal(enabled.buyerNode, buyerNode);
  assert.deepEqual(enabled.promotions, promotions);
  const freeModels = setup.sellers.map(({ id }) => id);
  assert.deepEqual(enabled.models, freeModels);
  assert.deepEqual(free.models, enabled.models);
  assert.equal(free.buyerNode, undefined);
  assert.equal(free.promotions, undefined);
  for (const { id } of [...shared.sharedBuyers, ...setup.accounts]) {
    const env = parseEnv(read(outputFolder + 'buyer-' + id + '.env'));
    const flag = id === promoted.id ? '1' : undefined;
    assert.equal(env.GATEWAY_SHARED_PROMOTIONS, flag);
    assert.equal(env.GATEWAY_WELCOME, '0');
  }
});

const allSlots = Array.from({ length: 8 }, (_, i) => ({
  id: 'free-' + i,
  operatorId: '123',
}));
const models = (count: number, prefix: string) =>
  Array.from({ length: count }, (_, i) => ({
    ...setup.sellers[0],
    id: prefix + i,
  }));
void test('shared buyers support the slot and model limits alongside invited accounts', (t) => {
  const { read, run } = fixture(t, {
    ...setup,
    accounts: [invited, ...setup.accounts],
    sharedBuyers: allSlots,
    sellers: models(32, 'm'),
  });
  assert.equal(run().status, 0);
  const { ACCOUNTS, SHARED_BUYERS } = JSON.parse(
    read(outputFolder + 'secrets.json'),
  );
  assert.equal(JSON.parse(ACCOUNTS).length, 3);
  assert.equal(JSON.parse(SHARED_BUYERS).length, 8);
  const { services } = JSON.parse(read(outputFolder + 'compose.json'));
  assert.equal(Object.keys(services).length, 10);
  assert.equal(
    parseEnv(read(outputFolder + 'buyer-731.env')).GATEWAY_OPERATOR_ID,
    undefined,
  );
});

void test('shared buyer setup rejects invalid slots, unsafe plans and oversized bindings before writing', (t) => {
  const slot = shared.sharedBuyers[0];
  for (const config of [
    { ...setup, sharedBuyers: [] },
    { ...shared, sharedBuyers: [slot, slot] },
    { ...shared, sharedBuyers: [promoted, { ...promoted, id: 'free-b' }] },
    { ...shared, sharedBuyers: [...allSlots, slot] },
    { ...shared, sharedBuyers: [{ ...slot, id: 'free-X' }] },
    { ...shared, sharedBuyers: [{ ...slot, id: '731' }] },
    { ...shared, sharedBuyers: [{ ...slot, operatorId: '0123' }] },
    { ...shared, sharedBuyers: [{ ...slot, welcome: true }] },
    ...[
      { buyerNode },
      { promotions },
      { buyerNode: buyerNode.toUpperCase(), promotions },
      { buyerNode: buyerNode.slice(1), promotions },
      { buyerNode, promotions: [] },
      { buyerNode, promotions: [...promotions, ...promotions] },
      { buyerNode, promotions: [...promotions, 'unknown'] },
    ].map((fields) => ({ ...shared, sharedBuyers: [{ ...slot, ...fields }] })),
    {
      ...shared,
      sharedBuyers: [promoted],
      sellers: [{ ...setup.sellers[0], id: WELCOME_NODES[0].id }],
    },
    { ...shared, welcome: true },
    { ...shared, sellers: undefined },
    { ...shared, sellers: [] },
    { ...shared, sellers: models(33, 'm') },
    { ...shared, sharedBuyers: allSlots, sellers: models(10, 'x'.repeat(120)) },
  ]) {
    const { file, run } = fixture(t, config);
    assert.notEqual(run().status, 0);
    assert.equal(existsSync(file(outputFolder)), false);
    assert.equal(existsSync(file('wrangler.private.jsonc')), false);
  }
});

void test('gateway pilot generation preserves login throttling and keeps optional analytics bindings separate and off', (t) => {
  for (const analyticsService of [undefined, 'gyblos-analytics-sandbox']) {
    const { run, read } = fixture(t, { ...setup, analyticsService });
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
  const { read, run } = fixture(t, {
    ...setup,
    analyticsService: 'analytics-private',
    grantService: 'grants-private',
  });
  assert.equal(run().status, 0);
  const worker = JSON.parse(read('wrangler.private.jsonc'));
  assert.equal(worker.vars.GRANT_ATTRIBUTION_FROM, undefined);
  assert.equal(worker.vars.PRODUCT_ANALYTICS, '0');
  assert.deepEqual(worker.services.at(-1), {
    binding: 'GRANT_ATTRIBUTION',
    entrypoint: 'GrantAttribution',
    service: 'grants-private',
  });
  const invalid = fixture(t, { ...setup, grantService: 'grants-private' });
  assert.notEqual(invalid.run().status, 0);
});

void test('only a private analytics service can configure optional queue wakeups and collection remains disabled', (t) => {
  const analyticsQueue = 'analytics-drain';
  const f = fixture(t, {
    ...setup,
    analyticsService: 'analytics-private',
    analyticsQueue,
  });
  assert.equal(f.run().status, 0);
  const settings = JSON.parse(f.read('wrangler.private.jsonc'));
  assert.equal(settings.vars.PRODUCT_ANALYTICS, '0');
  assert.deepEqual(settings.queues.producers, [
    { binding: 'ANALYTICS_QUEUE', queue: analyticsQueue },
  ]);
  assert.equal(settings.queues.consumers[0].queue, analyticsQueue);
  assert.equal(settings.queues.consumers[0].max_concurrency, 1);
  const unset = fixture(t, { ...setup, analyticsQueue });
  assert.notEqual(unset.run().status, 0);
});

void test('an invite-only shared setup provisions slots without enabling public signup', (t) => {
  const plan = { ...shared, sharedAccess: 'invited', accounts: [invited] };
  const f = fixture(t, plan);
  assert.equal(f.run().status, 0);
  const { vars } = JSON.parse(f.read('wrangler.private.jsonc'));
  assert.equal(vars.OPEN_SIGNUP, 'invited');
  assert.equal(vars.CREDITS_ENABLED, '0');
  assert.equal(vars.STRIPE_ENABLED, '0');
  const settings = JSON.parse(f.read(outputFolder + 'secrets.json'));
  assert.deepEqual(JSON.parse(settings.ACCOUNTS), [invited]);
  assert.equal(JSON.parse(settings.SHARED_BUYERS).length, 2);
  for (const invalid of [
    { ...plan, accounts: [] },
    { ...plan, accounts: setup.accounts, welcome: false },
    { ...plan, sharedBuyers: undefined },
    { ...plan, sharedAccess: 'invalid' },
  ]) {
    const attempt = fixture(t, invalid);
    assert.notEqual(attempt.run().status, 0);
    assert.equal(existsSync(attempt.file(outputFolder)), false);
    assert.equal(existsSync(attempt.file('wrangler.private.jsonc')), false);
  }
});
