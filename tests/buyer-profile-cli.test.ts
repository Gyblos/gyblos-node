import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import test from 'node:test';

import { buyer, document } from './support/buyer-cli-json';
import { home } from './support/buyer-init';

void test('buyer session commands support offline help and refuse unexpected arguments', async (t) => {
  const h = await home();
  t.after(() => rm(h.directory, { recursive: true, force: true }));
  for (const command of ['login', 'whoami', 'logout']) {
    const help = buyer(h.environment, [command, '--help']);
    assert.equal(help.status, 0, help.stderr);
    assert.ok(help.stdout.includes('gyblos buyer ' + command));
    const error = buyer(h.environment, [command, 'unknown', '--json']);
    assert.equal(error.status, 1);
    assert.equal(document(error.stdout).code, 'CLI_USAGE');
  }
});

void test('buyer login does not start an unattended claim', async (t) => {
  const h = await home();
  t.after(() => rm(h.directory, { recursive: true, force: true }));
  const result = buyer(h.environment, ['login', '--json']);
  assert.equal(result.status, 1);
  assert.equal(document(result.stdout).code, 'CLI_USAGE');
});

void test('the buyer release origin matches the dedicated auth Worker domain', async () => {
  const { BUYER_AUTH_ORIGIN } = await import('@gyblos/config/buyer-auth');
  const { readFile } = await import('node:fs/promises');
  const file = await readFile(
    new URL('../apps/buyer-auth/wrangler.jsonc', import.meta.url),
    'utf8',
  );
  const domain = new URL(BUYER_AUTH_ORIGIN);
  assert.equal(domain.protocol, 'https:');
  assert.ok(file.includes('"pattern": "' + domain.hostname + '"'));
  assert.ok(file.includes('"custom_domain": true'));
});

void test('CLI login trusts the deployed issuer without enforcing inference during rollout', async () => {
  const config = await import('@gyblos/config/buyer-auth');
  const { parseBuyerAuthKey } = await import('@gyblos/protocol/buyer-auth');
  const { readFileSync } = await import('node:fs');
  const { default: ts } = await import('typescript');
  const file = new URL('../apps/buyer-auth/wrangler.jsonc', import.meta.url);
  const { config: worker, error } = ts.parseConfigFileTextToJson(
    file.pathname,
    readFileSync(file, 'utf8'),
  );
  assert.equal(error, undefined);
  assert.equal(config.BUYER_AUTH_REQUIRED, false);
  assert.equal(config.SELLER_REQUIRES_BUYER_AUTH, false);
  assert.deepEqual(config.BUYER_AUTH_KEYS, []);
  assert.ok(config.BUYER_LOGIN_KEYS?.length, 'Missing trusted login keys');
  const keys = config.BUYER_LOGIN_KEYS.map(parseBuyerAuthKey);
  const vars = Reflect.get(worker, 'vars');
  assert.ok(keys.some((key) => key.kid === Reflect.get(vars, 'AUTH_KEY_ID')));
  assert.ok(Reflect.get(vars, 'AUTH_GITHUB_CLIENT_ID'));
  assert.equal(Reflect.has(vars, 'AUTH_SIGNING_KEY'), false);
  const databases = Reflect.get(worker, 'd1_databases');
  assert.equal(databases.length, 1);
  assert.equal(databases[0].binding, 'AUTH_DB');
  assert.equal(databases[0].database_name, 'gyblos-buyer-auth');
});
