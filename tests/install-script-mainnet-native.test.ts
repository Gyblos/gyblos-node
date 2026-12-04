import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { MAINNET_USDC } from '@gyblos/config';

import { harness } from './support/install-harness';
import { REPOSITORY_ROOT } from './support/node-config-fixtures';

const OWNER = '11111111111111111111111111111112';
const NATIVE_VERSION = '0.1.0-beta.9';
const NATIVE_NAME = `gyblos-${NATIVE_VERSION}-linux-x64`;
const FAKE_GYBLOS = `#!/bin/sh
case "$*" in
  doctor) printf 'doctor token=%s\\n' "\${GYBLOS_RELAY_TOKEN:+set}" >>"$FAKE_GYBLOS_LOG" ;;
  *) printf '%s\\n' "$*" >>"$FAKE_GYBLOS_LOG" ;;
esac
case "$*" in
  doctor)
    printf 'Seller doctor (read-only)\\n  owner  ${OWNER}\\n'
    exit "\${FAKE_DOCTOR_EXIT:-0}" ;;
  'config validate --config '*) exit "\${FAKE_VALIDATE_EXIT:-0}" ;;
esac
exit 0
`;
const FAKE_UNAME = `#!/bin/sh
case "$1" in
  -s) printf '%s\\n' "\${FAKE_UNAME_S:-Linux}" ;;
  -m) printf '%s\\n' "\${FAKE_UNAME_M:-x86_64}" ;;
esac
`;

function executable(path: string, text: string) {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

async function nativeHarness() {
  const install = await harness({ curl: true, copy: true, cosign: true });
  const bin = join(install.root, 'bin');
  for (const name of ['ollama', 'systemctl', 'launchctl'])
    executable(
      join(bin, name),
      `#!/bin/sh\nprintf '${name} %s\\n' "$*" >>"$FAKE_SYSTEM_LOG"\n`,
    );
  executable(join(bin, 'uname'), FAKE_UNAME);
  const stage = join(install.root, 'stage', NATIVE_VERSION);
  mkdirSync(join(stage, NATIVE_NAME, 'bin'), { recursive: true });
  executable(join(stage, NATIVE_NAME, 'bin', 'gyblos'), FAKE_GYBLOS);
  const archive = join(install.release, `${NATIVE_NAME}.tar.gz`);
  spawnSync('tar', ['-czf', archive, '-C', stage, NATIVE_NAME]);
  writeFileSync(`${archive}.sigstore.json`, '{}');
  const sha = createHash('sha256').update(readFileSync(archive)).digest('hex');
  const pinned = spawnSync(
    'sh',
    [
      'scripts/pin-installer.sh',
      `ghcr.io/gyblos/seller:${NATIVE_VERSION}@sha256:${'a'.repeat(64)}`,
      install.script,
    ],
    {
      cwd: REPOSITORY_ROOT,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        NATIVE_PINS: `darwin-arm64=${'b'.repeat(64)} linux-x64=${sha} linux-arm64=${'c'.repeat(64)}`,
      },
    },
  );
  assert.equal(pinned.status, 0, pinned.stderr);
  const home = join(install.root, '.gyblos');
  const gyblosLog = join(install.root, 'gyblos.log');
  const systemLog = join(install.root, 'system.log');
  const read = (path: string) =>
    existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n') : [];
  const run = (env: Record<string, string> = {}, args: string[] = []) =>
    install.run(
      {
        FAKE_DOCKER_INFO_EXIT: '1',
        GYBLOS_GUIDED: '0',
        FAKE_GYBLOS_LOG: gyblosLog,
        FAKE_SYSTEM_LOG: systemLog,
        ...env,
      },
      args,
    );
  return {
    ...install,
    home,
    run,
    gyblos: () => read(gyblosLog),
    system: () => read(systemLog),
  };
}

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
