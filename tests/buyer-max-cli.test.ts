import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import test from 'node:test';

import { buildBuyerInit, initializeBuyer } from '@gyblos/node/buyer-init';

import { readBuyerConfig } from './support/buyer-config';
import { answers, home, role } from './support/buyer-init';

type Config = ReturnType<typeof buildBuyerInit>;

void test('the max command stores the spending maximum per answer in exact atomic USDC and refuses anything else without rewriting the file', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(
    { ...answers(), maxUsdc: '0' },
    { environment: fixture.environment, prepareRole: async () => role() },
  );
  const read = () => readBuyerConfig<Config>(fixture.path);
  const run = (...args: string[]) =>
    spawnSync(
      process.execPath,
      ['--import', 'tsx', 'apps/node/src/bin.ts', 'buyer', 'max', ...args],
      { env: { ...process.env, ...fixture.environment }, encoding: 'utf8' },
    );

  const saved = run('0.5');
  assert.equal(saved.status, 0, saved.stderr);
  assert.match(saved.stdout, /Spending maximum per answer saved: 0\.5 USDC/);
  assert.equal((await read()).request.maxAtomic, '500000');
  assert.match(await readFile(fixture.path, 'utf8'), /max_usdc = /);

  const json = run('--json', '0.000001');
  assert.equal(json.status, 0, json.stderr);
  const document = JSON.parse(json.stdout) as {
    ok: boolean;
    data: { command: string; maxAtomic: string };
  };
  assert.equal(document.ok, true);
  assert.equal(document.data.command, 'max');
  assert.equal(document.data.maxAtomic, '1');
  assert.equal((await read()).request.maxAtomic, '1');

  const free = run('0');
  assert.equal(free.status, 0, free.stderr);
  assert.equal((await read()).request.maxAtomic, '0');
  assert.match(free.stdout, /Spending maximum per answer saved: 0 USDC/);

  const text = await readFile(fixture.path, 'utf8');
  for (const args of [[], ['1', '2'], ['-1'], ['abc'], ['0.0000001']]) {
    const refused = run(...args);
    assert.notEqual(refused.status, 0, args.join(' '));
    assert.match(refused.stderr, /gyblos buyer max <USDC/, args.join(' '));
  }
  assert.equal(await readFile(fixture.path, 'utf8'), text);
});

void test('the max command refuses a maximum above the channel deposit and keeps the file', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(
    { ...answers(), maxUsdc: '0' },
    { environment: fixture.environment, prepareRole: async () => role() },
  );
  const before = await readFile(fixture.path, 'utf8');
  for (const amount of ['2', '18446744073709.551616']) {
    const refused = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'apps/node/src/bin.ts', 'buyer', 'max', amount],
      { env: { ...process.env, ...fixture.environment }, encoding: 'utf8' },
    );
    assert.equal(refused.status, 1, amount);
    assert.match(refused.stderr, /exceeds the channel deposit/, amount);
  }
  assert.equal(await readFile(fixture.path, 'utf8'), before);
});

void test('the max command asks for buyer init before a buyer home exists', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const refused = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'apps/node/src/bin.ts', 'buyer', 'max', '0.5'],
    { env: { ...process.env, ...fixture.environment }, encoding: 'utf8' },
  );
  assert.equal(refused.status, 1);
  assert.match(
    refused.stderr,
    /^No buyer settings found in this home\. Run `gyblos buyer init` first\. It keeps a wallet and payment records that are already here\.$/m,
  );
});

void test('the max command asks for price limits only while they keep the buyer from paying', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(
    {
      ...answers(),
      sellerOwner: '',
      sellerNodeId: '',
      maxUsdc: '0',
    },
    { environment: fixture.environment, prepareRole: async () => role() },
  );
  const run = (...args: string[]) => {
    const result = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'apps/node/src/bin.ts', 'buyer', ...args],
      { env: { ...process.env, ...fixture.environment }, encoding: 'utf8' },
    );
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const saved = 'Spending maximum per answer saved: 0.1 USDC.\n';
  const missing =
    /^To also pay for answers: set the highest prices you accept, .*for example: `gyblos buyer auto 5 10`\.$/m;
  assert.match(run('max', '0.1'), missing);
  run('auto', '0', '10');
  assert.equal(run('max', '0.1'), saved);
  run('auto', 'off');
  assert.match(run('max', '0.1'), missing);
});
