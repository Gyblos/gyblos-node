import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
    assert.equal(install.run({}, ['--network', 'devnet']).status, 0);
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

void test('native: an account-level seller service for another home is refused before anything is touched', async () => {
  const install = await nativeHarness();
  try {
    const unit = join(
      install.root,
      '.config/systemd/user/gyblos-seller.service',
    );
    mkdirSync(join(install.root, '.config/systemd/user'), { recursive: true });
    writeFileSync(
      unit,
      '[Service]\nEnvironment="GYBLOS_HOME=/some/other/home"\n',
    );
    const result = install.run({}, ['--network', 'mainnet']);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /another seller home/);
    assert.equal(
      readFileSync(unit, 'utf8'),
      '[Service]\nEnvironment="GYBLOS_HOME=/some/other/home"\n',
    );
    assert.equal(existsSync(join(install.home, 'config.toml')), false);
    assert.equal(existsSync(join(install.home, 'app')), false);
    assert.deepEqual(install.gyblos(), []);
  } finally {
    await install.cleanup();
  }
});

void test('native: a service for the same home does not block the install', async () => {
  const install = await nativeHarness();
  try {
    const unit = join(
      install.root,
      '.config/systemd/user/gyblos-seller.service',
    );
    mkdirSync(join(install.root, '.config/systemd/user'), { recursive: true });
    writeFileSync(
      unit,
      `[Service]\nEnvironment="GYBLOS_HOME=${install.home}"\n`,
    );
    const result = install.run({}, ['--network', 'mainnet']);
    assert.equal(result.status, 0, result.output);
    assert.ok(install.gyblos().includes('seller service install'));
  } finally {
    await install.cleanup();
  }
});

void test('native: a launchd agent for another home is refused too', async () => {
  const install = await nativeHarness();
  try {
    const plist = join(
      install.root,
      'Library/LaunchAgents/com.gyblos.seller.plist',
    );
    mkdirSync(join(install.root, 'Library/LaunchAgents'), { recursive: true });
    writeFileSync(
      plist,
      '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n  <key>EnvironmentVariables</key>\n  <dict>\n    <key>GYBLOS_HOME</key>\n    <string>/some/other/home</string>\n  </dict>\n</dict>\n</plist>\n',
    );
    const result = install.run(
      { FAKE_UNAME_S: 'Darwin', FAKE_UNAME_M: 'arm64' },
      ['--network', 'mainnet'],
    );
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /another seller home/);
    assert.deepEqual(install.gyblos(), []);
  } finally {
    await install.cleanup();
  }
});

void test('native: a rerun on a home whose seller role already exists saves the new GYBLOS_RPC_URL as the seller RPC, unprinted', async () => {
  const install = await nativeHarness();
  try {
    const url = 'https://rpc.example.com/v1?key=secret123';
    const first = install.run({ GYBLOS_RPC_URL: url }, [
      '--network',
      'mainnet',
    ]);
    assert.equal(first.status, 0, first.output);
    assert.ok(
      !install.gyblos().includes('seller rpc set'),
      install.gyblos().join('\n'),
    );
    mkdirSync(join(install.home, 'seller'), { recursive: true });
    writeFileSync(join(install.home, 'seller', 'role.json'), '{}\n');
    const url2 = 'https://other.example.com/v2?key=other456';
    const again = install.run({ GYBLOS_RPC_URL: url2 }, [
      '--network',
      'mainnet',
    ]);
    assert.equal(again.status, 0, again.output);
    assert.ok(
      install.gyblos().includes('seller rpc set'),
      install.gyblos().join('\n'),
    );
    assert.ok(install.gyblos().includes(`rpc set url=${url2}`));
    assert.equal(again.output.includes(url2), false);
    assert.doesNotMatch(
      readFileSync(join(install.home, 'seller.env'), 'utf8'),
      /GYBLOS_RPC_URL/,
    );
  } finally {
    await install.cleanup();
  }
});

void test('native: a service registered for the same home with a trailing slash does not block the install', async () => {
  const install = await nativeHarness();
  try {
    const unit = join(
      install.root,
      '.config/systemd/user/gyblos-seller.service',
    );
    mkdirSync(join(install.root, '.config/systemd/user'), { recursive: true });
    writeFileSync(
      unit,
      `[Service]\nEnvironment="GYBLOS_HOME=${install.home}"\n`,
    );
    const result = install.run({ GYBLOS_HOME: `${install.home}/` }, [
      '--network',
      'mainnet',
    ]);
    assert.equal(result.status, 0, result.output);
    assert.ok(install.gyblos().includes('seller service install'));
  } finally {
    await install.cleanup();
  }
});

void test('native: a launchd agent for the same home, XML-escaped, does not block the install', async () => {
  const install = await nativeHarness();
  try {
    const home = join(install.root, 'home&co');
    const plist = join(
      install.root,
      'Library/LaunchAgents/com.gyblos.seller.plist',
    );
    mkdirSync(join(install.root, 'Library/LaunchAgents'), { recursive: true });
    writeFileSync(
      plist,
      `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n  <key>EnvironmentVariables</key>\n  <dict>\n    <key>GYBLOS_HOME</key>\n    <string>${home.replaceAll('&', '&amp;')}</string>\n  </dict>\n</dict>\n</plist>\n`,
    );
    const result = install.run(
      { FAKE_UNAME_S: 'Darwin', FAKE_UNAME_M: 'arm64', GYBLOS_HOME: home },
      ['--network', 'mainnet'],
    );
    assert.equal(result.status, 0, result.output);
    assert.ok(install.gyblos().includes('seller service install'));
  } finally {
    await install.cleanup();
  }
});

void test('native: under a terminal a rerun with an existing role applies the env RPC without prompting (stdin closed)', async (t) => {
  const install = await nativeHarness();
  try {
    const url = 'https://rpc.example.com/v1?key=secret123';
    assert.equal(
      install.run({ GYBLOS_RPC_URL: url }, ['--network', 'mainnet']).status,
      0,
    );
    mkdirSync(join(install.home, 'seller'), { recursive: true });
    writeFileSync(join(install.home, 'seller', 'role.json'), '{}\n');
    const url2 = 'https://other.example.com/v2?key=other456';
    const pty = install.runPty({ GYBLOS_RPC_URL: url2 }, [
      '--network',
      'mainnet',
    ]);
    if (pty === null) {
      t.skip('no supported script(1) on this platform');
      return;
    }
    assert.ok(
      pty.output.includes('PTY-OK'),
      'the child really had a pseudo-terminal',
    );
    assert.doesNotMatch(pty.output, /RPC URL:/);
    assert.ok(
      !install.gyblos().some((line) => line.startsWith('rpc set prompted=')),
      install.gyblos().join('\n'),
    );
    assert.ok(install.gyblos().includes('seller rpc set'));
    assert.ok(install.gyblos().includes(`rpc set url=${url2}`));
    assert.equal(pty.output.includes(url2), false);
  } finally {
    await install.cleanup();
  }
});

void test('native: a launchd plist value is decoded once, &amp; last, so a home literally named ...&lt; matches', async () => {
  const install = await nativeHarness();
  try {
    const home = join(install.root, 'home&lt;');
    const plist = join(
      install.root,
      'Library/LaunchAgents/com.gyblos.seller.plist',
    );
    mkdirSync(join(install.root, 'Library/LaunchAgents'), { recursive: true });
    writeFileSync(
      plist,
      `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n  <key>EnvironmentVariables</key>\n  <dict>\n    <key>GYBLOS_HOME</key>\n    <string>${home.replaceAll('&', '&amp;')}</string>\n  </dict>\n</dict>\n</plist>\n`,
    );
    const result = install.run(
      { FAKE_UNAME_S: 'Darwin', FAKE_UNAME_M: 'arm64', GYBLOS_HOME: home },
      ['--network', 'mainnet'],
    );
    assert.equal(result.status, 0, result.output);
    assert.ok(install.gyblos().includes('seller service install'));
  } finally {
    await install.cleanup();
  }
});

void test('native: a GYBLOS_RPC_URL with & reaches setup unchanged and is not written to seller.env', async () => {
  const install = await nativeHarness();
  try {
    const url = 'https://rpc.example.com/?key=abc&region=us';
    const result = install.run({ GYBLOS_RPC_URL: url }, [
      '--network',
      'mainnet',
    ]);
    assert.equal(result.status, 0, result.output);
    assert.ok(
      install.gyblos().includes(`setup rpc=${url}`),
      install.gyblos().join('\n'),
    );
    assert.doesNotMatch(
      readFileSync(join(install.home, 'seller.env'), 'utf8'),
      /GYBLOS_RPC_URL/,
    );
  } finally {
    await install.cleanup();
  }
});
