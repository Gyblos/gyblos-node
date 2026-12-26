import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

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
  assert.equal(worker.d1_databases[0].database_id, setup.databaseId);
  assert.equal(worker.vars.ORIGIN, 'https://' + setup.consoleHost);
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
