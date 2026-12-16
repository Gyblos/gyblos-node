import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { DEVNET_USDC, MAINNET_USDC } from '@gyblos/config';

import { harness } from './support/install-harness';
import { nativeHarness } from './support/install-native-harness';

void test('native: with no --network a new seller home installs on mainnet', async () => {
  const install = await nativeHarness();
  try {
    const result = install.run();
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
  } finally {
    await install.cleanup();
  }
});

void test('native: with no --network an existing devnet home continues on devnet', async () => {
  const install = await nativeHarness();
  try {
    assert.equal(install.run({}, ['--network', 'devnet']).status, 0);
    const again = install.run();
    assert.equal(again.status, 0, again.output);
    assert.match(again.output, /Continuing the existing devnet seller home/);
    assert.match(
      readFileSync(join(install.home, 'config.toml'), 'utf8'),
      /^network = "devnet"$/m,
    );
    assert.ok(
      !install.gyblos().includes(`setup --role seller --mint ${MAINNET_USDC}`),
      install.gyblos().join('\n'),
    );
    assert.ok(
      install.gyblos().includes(`setup --role seller --mint ${DEVNET_USDC}`),
    );
  } finally {
    await install.cleanup();
  }
});

void test('docker: with no --network a new seller home installs on mainnet', async () => {
  const install = await harness();
  try {
    const result = install.run();
    assert.equal(result.status, 0, result.output);
    assert.match(install.file('config.toml'), /^network = "mainnet"$/m);
    assert.ok(
      install.calls().some((call) => call.includes(`--mint ${MAINNET_USDC}`)),
      install.calls().join('\n'),
    );
  } finally {
    await install.cleanup();
  }
});

void test('docker: with no --network an existing devnet home continues on devnet', async () => {
  const install = await harness();
  try {
    assert.equal(install.run({}, ['--network', 'devnet']).status, 0);
    const again = install.run();
    assert.equal(again.status, 0, again.output);
    assert.match(again.output, /Continuing the existing devnet seller home/);
    assert.match(install.file('config.toml'), /^network = "devnet"$/m);
    assert.ok(
      !install.calls().some((call) => call.includes(`--mint ${MAINNET_USDC}`)),
    );
  } finally {
    await install.cleanup();
  }
});

void test('native: with no --network an existing mainnet home continues on mainnet', async () => {
  const install = await nativeHarness();
  try {
    assert.equal(install.run({}, ['--network', 'mainnet']).status, 0);
    const again = install.run();
    assert.equal(again.status, 0, again.output);
    assert.match(again.output, /Continuing the existing mainnet seller home/);
    assert.doesNotMatch(again.output, /existing devnet seller home/);
  } finally {
    await install.cleanup();
  }
});

void test('docker: with no --network a home with seller files but no config.toml stays on devnet', async () => {
  const install = await harness();
  try {
    mkdirSync(install.directory);
    writeFileSync(join(install.directory, 'compose.yaml'), 'services: {}\n');
    const result = install.run();
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /Continuing the existing devnet seller home/);
    assert.match(install.file('config.toml'), /^network = "devnet"$/m);
  } finally {
    await install.cleanup();
  }
});
