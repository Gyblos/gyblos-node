import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { MAINNET_USDC } from '@gyblos/config';

import { nativeHarness } from './support/install-native-harness';

void test('native: --network mainnet installs a fresh mainnet home with the mainnet USDC mint', async () => {
  const install = await nativeHarness();
  try {
    const result = install.run({}, ['--network', 'mainnet']);
    assert.equal(result.status, 0, result.output);
    assert.match(
      readFileSync(join(install.home, 'config.toml'), 'utf8'),
      /^network = "mainnet"$/m,
    );
    assert.ok(
      install.gyblos().includes(`setup --role seller --mint ${MAINNET_USDC}`),
      install.gyblos().join('\n'),
    );
    assert.match(
      result.output,
      /Mainnet install: a dependable mainnet RPC is required\./,
    );
    assert.match(
      result.output,
      /Creating fresh seller keys for this new mainnet home/,
    );
  } finally {
    await install.cleanup();
  }
});

void test('native: a second mainnet run continues the mainnet home; a devnet home is refused naming GYBLOS_HOME', async () => {
  const install = await nativeHarness();
  try {
    assert.equal(install.run().status, 0);
    const before = install.gyblos().length;
    const refused = install.run({}, ['--network', 'mainnet']);
    assert.equal(refused.status, 1, refused.output);
    assert.match(refused.stderr, /GYBLOS_HOME/);
    assert.equal(install.gyblos().length, before);
    assert.ok(
      !install.gyblos().includes(`setup --role seller --mint ${MAINNET_USDC}`),
    );
  } finally {
    await install.cleanup();
  }
  const mainnet = await nativeHarness();
  try {
    assert.equal(mainnet.run({}, ['--network', 'mainnet']).status, 0);
    const again = mainnet.run({}, ['--network', 'mainnet']);
    assert.equal(again.status, 0, again.output);
    assert.match(again.output, /Continuing the existing mainnet seller home/);
    assert.match(
      readFileSync(join(mainnet.home, 'config.toml'), 'utf8'),
      /^network = "mainnet"$/m,
    );
  } finally {
    await mainnet.cleanup();
  }
});

void test('native: a home with role keys but no config.toml is refused', async () => {
  const install = await nativeHarness();
  try {
    mkdirSync(join(install.home, 'seller'), { recursive: true });
    writeFileSync(join(install.home, 'seller', 'role.json'), '{}\n');
    const refused = install.run({}, ['--network', 'mainnet']);
    assert.equal(refused.status, 1, refused.output);
    assert.match(
      refused.stderr,
      /does not reuse or convert an existing seller home/,
    );
    assert.match(refused.stderr, /GYBLOS_HOME/);
  } finally {
    await install.cleanup();
  }
});
