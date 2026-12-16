import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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

void test('native: a fresh install that failed before writing config.toml installs on mainnet when rerun', async () => {
  const install = await nativeHarness();
  try {
    const failed = install.run({ FAKE_CURL_EXIT: '22' });
    assert.equal(failed.status, 1, failed.output);
    const again = install.run();
    assert.equal(again.status, 0, again.output);
    assert.doesNotMatch(again.output, /existing devnet seller home/);
    assert.match(
      readFileSync(join(install.home, 'config.toml'), 'utf8'),
      /^network = "mainnet"$/m,
    );
  } finally {
    await install.cleanup();
  }
});

void test('docker: publish and update with no --network keep a devnet home on devnet', async () => {
  const install = await harness({ curl: true, copy: true });
  try {
    assert.equal(install.run({}, ['--network', 'devnet']).status, 0);
    const publish = install.run({}, ['publish']);
    assert.equal(publish.status, 0, publish.output);
    assert.match(publish.output, /Continuing the existing devnet seller home/);
    assert.match(install.file('config.toml'), /^network = "devnet"$/m);
    assert.match(install.file('config.toml'), /^publish = true$/m);
  } finally {
    await install.cleanup();
  }
});

void test('docker: with no --network a kept seller volume and no host files stops without writing a config', async () => {
  const install = await harness({ curl: true, copy: true });
  try {
    const env = { FAKE_VOLUME: 'seller_gyblos' };
    const refused = install.run(env);
    assert.equal(refused.status, 1, refused.output);
    assert.match(refused.output, /seller_gyblos/);
    assert.match(refused.output, /new folder/);
    assert.throws(() => install.file('config.toml'));
  } finally {
    await install.cleanup();
  }
});

void test('docker: an explicit --network does not reuse a kept seller volume without seller files', async () => {
  const install = await harness({ curl: true, copy: true });
  try {
    const env = { FAKE_VOLUME: 'seller_gyblos' };
    for (const network of ['mainnet', 'devnet']) {
      const refused = install.run(env, ['--network', network]);
      assert.equal(refused.status, 1, refused.output);
      assert.match(refused.output, /seller_gyblos/);
      assert.throws(() => install.file('config.toml'));
    }
    assert.ok(!install.calls().some((call) => call.includes('setup --role')));
  } finally {
    await install.cleanup();
  }
});

void test('docker: a relative GYBLOS_DIR checks the volume of the folder it names', async () => {
  const install = await harness({ curl: true, copy: true });
  try {
    const project = join(install.root, 'project');
    mkdirSync(project);
    const refused = install.run(
      { GYBLOS_DIR: '.', FAKE_VOLUME: 'project_gyblos' },
      [],
      project,
    );
    assert.equal(refused.status, 1, refused.output);
    assert.match(refused.output, /project_gyblos/);
  } finally {
    await install.cleanup();
  }
});

void test('docker: COMPOSE_PROJECT_NAME names the kept volume the installer checks', async () => {
  const install = await harness({ curl: true, copy: true });
  try {
    const folder = join(install.root, 'other');
    mkdirSync(folder);
    const refused = install.run(
      {
        GYBLOS_DIR: '.',
        COMPOSE_PROJECT_NAME: 'project',
        FAKE_VOLUME: 'project_gyblos',
      },
      [],
      folder,
    );
    assert.equal(refused.status, 1, refused.output);
    assert.match(refused.output, /project_gyblos/);
    assert.throws(() => install.file('config.toml'));
  } finally {
    await install.cleanup();
  }
});

void test('docker: COMPOSE_PROJECT_NAME does not refuse an unrelated default volume', async () => {
  const install = await harness({ curl: true, copy: true });
  try {
    const folder = join(install.root, 'seller');
    mkdirSync(folder);
    const result = install.run(
      {
        GYBLOS_DIR: '.',
        COMPOSE_PROJECT_NAME: 'seller-test',
        FAKE_VOLUME: 'seller_gyblos',
      },
      ['--network', 'devnet'],
      folder,
    );
    assert.doesNotMatch(result.output, /already holds seller keys/);
    assert.equal(result.status, 0, result.output);
  } finally {
    await install.cleanup();
  }
});

void test('docker: a COMPOSE_PROJECT_NAME in the folder .env names the kept volume the installer checks', async () => {
  const install = await harness({ curl: true, copy: true });
  try {
    const folder = join(install.root, 'envdir');
    mkdirSync(folder);
    writeFileSync(join(folder, '.env'), 'COMPOSE_PROJECT_NAME=envproj\n');
    const refused = install.run(
      { GYBLOS_DIR: '.', FAKE_VOLUME: 'envproj_gyblos' },
      [],
      folder,
    );
    assert.equal(refused.status, 1, refused.output);
    assert.match(refused.output, /envproj_gyblos/);
    assert.throws(() => install.file('config.toml'));
  } finally {
    await install.cleanup();
  }
});

void test('docker: a COMPOSE_PROJECT_NAME set empty in the shell overrides the folder .env', async () => {
  const install = await harness({ curl: true, copy: true });
  try {
    const folder = join(install.root, 'envdir');
    mkdirSync(folder);
    writeFileSync(join(folder, '.env'), 'COMPOSE_PROJECT_NAME=envproj\n');
    const refused = install.run(
      {
        GYBLOS_DIR: '.',
        COMPOSE_PROJECT_NAME: '',
        FAKE_VOLUME: 'envproj_gyblos',
      },
      [],
      folder,
    );
    assert.equal(refused.status, 0, refused.output);
    assert.doesNotMatch(refused.output, /already holds seller keys/);
  } finally {
    await install.cleanup();
  }
});

void test('docker: a config.toml whose network is not readable stops the install instead of guessing devnet', async () => {
  const install = await harness({ curl: true, copy: true });
  try {
    mkdirSync(install.directory);
    writeFileSync(
      join(install.directory, 'config.toml'),
      'version = 1\n\n[node]\nnetwork = "mainnet-beta"\n',
    );
    const result = install.run();
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /config\.toml/);
    assert.doesNotMatch(result.output, /devnet seller home/);
    assert.ok(!install.calls().some((call) => call.includes('setup --role')));
  } finally {
    await install.cleanup();
  }
});

void test('docker: publish with the other --network stops on a home whose config.toml names a network', async () => {
  for (const [kept, other] of [
    ['mainnet', 'devnet'],
    ['devnet', 'mainnet'],
  ] as const) {
    const install = await harness({ curl: true, copy: true });
    try {
      assert.equal(install.run({}, ['--network', kept]).status, 0);
      const before = install.file('config.toml');
      const publish = install.run({}, ['--network', other, 'publish']);
      assert.equal(publish.status, 1, publish.output);
      assert.match(publish.output, new RegExp(`network = "${kept}"`));
      assert.equal(install.file('config.toml'), before);
    } finally {
      await install.cleanup();
    }
  }
});

void test('docker: a config.toml that names its network with single quotes is read as that network', async () => {
  const install = await harness({ curl: true, copy: true });
  try {
    mkdirSync(install.directory);
    const config = "version = 1\n\n[node]\nnetwork = 'mainnet'\n";
    writeFileSync(join(install.directory, 'config.toml'), config);
    const result = install.run({}, ['--network', 'devnet']);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /network = "mainnet"/);
    assert.equal(install.file('config.toml'), config);
    assert.ok(!install.calls().some((call) => call.includes('setup --role')));
  } finally {
    await install.cleanup();
  }
});

void test('docker: a home whose seller role uses the mainnet mint is not continued on devnet without a config.toml', async () => {
  const install = await harness({ curl: true, copy: true });
  try {
    mkdirSync(join(install.directory, 'seller'), { recursive: true });
    writeFileSync(
      join(install.directory, 'seller', 'role.json'),
      JSON.stringify({ role: 'seller', mint: MAINNET_USDC }) + '\n',
    );
    const result = install.run();
    assert.equal(result.status, 1, result.output);
    assert.doesNotMatch(
      result.output,
      /Continuing the existing devnet seller home/,
    );
    assert.throws(() => install.file('config.toml'));
    assert.ok(!install.calls().some((call) => call.includes('setup --role')));
  } finally {
    await install.cleanup();
  }
});

void test('docker: an explicit devnet does not write over a mainnet seller role that has no config.toml', async () => {
  const install = await harness({ curl: true, copy: true });
  try {
    mkdirSync(join(install.directory, 'seller'), { recursive: true });
    writeFileSync(
      join(install.directory, 'seller', 'role.json'),
      JSON.stringify({ role: 'seller', mint: MAINNET_USDC }) + '\n',
    );
    const result = install.run({}, ['--network', 'devnet']);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /mainnet/);
    assert.throws(() => install.file('config.toml'));
    assert.ok(!install.calls().some((call) => call.includes('setup --role')));
  } finally {
    await install.cleanup();
  }
});

void test('docker: an explicit devnet stops on a config.toml whose network is written as a dotted key', async () => {
  const install = await harness({ curl: true, copy: true });
  try {
    mkdirSync(install.directory);
    const config = 'version = 1\nnode.network = "mainnet"\n';
    writeFileSync(join(install.directory, 'config.toml'), config);
    const result = install.run({}, ['--network', 'devnet']);
    assert.equal(result.status, 1, result.output);
    assert.equal(install.file('config.toml'), config);
    assert.ok(!install.calls().some((call) => call.includes('setup --role')));
  } finally {
    await install.cleanup();
  }
});

void test(
  'docker: an explicit devnet stops on a config.toml it cannot read',
  { skip: process.getuid?.() === 0 && 'root reads files with mode 000' },
  async () => {
    const install = await harness({ curl: true, copy: true });
    try {
      mkdirSync(install.directory);
      const config = 'version = 1\n\n[node]\nnetwork = "mainnet"\n';
      const path = join(install.directory, 'config.toml');
      writeFileSync(path, config);
      chmodSync(path, 0o000);
      const result = install.run({}, ['--network', 'devnet']);
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /config\.toml cannot be read/);
      assert.ok(!install.calls().some((call) => call.includes('setup --role')));
      chmodSync(path, 0o600);
      assert.equal(install.file('config.toml'), config);
    } finally {
      await install.cleanup();
    }
  },
);

void test('docker: an explicit devnet beside a mainnet seller role does not suggest --network mainnet', async () => {
  const install = await harness({ curl: true, copy: true });
  try {
    mkdirSync(join(install.directory, 'seller'), { recursive: true });
    writeFileSync(
      join(install.directory, 'seller', 'role.json'),
      JSON.stringify({ role: 'seller', mint: MAINNET_USDC }) + '\n',
    );
    const config = 'version = 1\n\n[node]\nnetwork = "devnet"\n';
    writeFileSync(join(install.directory, 'config.toml'), config);
    const result = install.run({}, ['--network', 'devnet']);
    assert.equal(result.status, 1, result.output);
    assert.doesNotMatch(result.output, /--network mainnet/);
    assert.equal(install.file('config.toml'), config);
    assert.ok(!install.calls().some((call) => call.includes('setup --role')));
  } finally {
    await install.cleanup();
  }
});
