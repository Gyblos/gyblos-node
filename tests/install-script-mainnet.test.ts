import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import {
  DEVNET_USDC,
  MAINNET_USDC,
  ROLE_FILES,
  ROLE_KEY_FILES,
} from '@gyblos/config';

import { harness, SCRIPT } from './support/install-harness';
import { REPOSITORY_ROOT } from './support/node-config-fixtures';

const OWNER = '11111111111111111111111111111112';
const FEE_PAYER = '11111111111111111111111111111113';
const DOCTOR = `Seller doctor (read-only)\n  OK    config\nSeller identity (public; \`gyblos seller register\` enrolls it in discovery):\n  nodeId  ${'a'.repeat(64)}\n  owner   ${OWNER}\n  fee payer  ${FEE_PAYER}  (pays channel transactions once an offer has a price; send it about 0.05 devnet SOL first)\nResult: READY`;
const RPC = 'https://rpc.example.com/v1?key=secret123';
const RPC2 = 'https://other.example.com/v2?key=other456';
const SETUP = (mint: string) =>
  `compose run --rm seller setup --role seller --mint ${mint}`;
const USAGE =
  /Usage: sh install\.sh \[--network mainnet\|devnet\] \[publish\|unpublish\|update\]/;
const DEVNET = ['--network', 'devnet'];
const NEW_IMAGE = `ghcr.io/gyblos/seller:9.9.9@sha256:${'b'.repeat(64)}`;

void test('the installer pins the canonical USDC mints of packages/config/src/network.ts', () => {
  const installer = readFileSync(SCRIPT, 'utf8');
  const value = (name: string) =>
    installer.match(new RegExp(`^${name}=(.+)$`, 'm'))?.[1];
  assert.equal(value('MINT'), DEVNET_USDC);
  assert.equal(value('MAINNET_MINT'), MAINNET_USDC);
});

void test('the installer refuses the seller key files of packages/config ROLE_FILES/ROLE_KEY_FILES', () => {
  const installer = readFileSync(SCRIPT, 'utf8');
  for (const file of [
    ROLE_FILES.nodeKey,
    ROLE_KEY_FILES.owner,
    ROLE_KEY_FILES.authorizer,
    ROLE_KEY_FILES.facilitator,
  ])
    assert.ok(installer.includes(`seller/${file}`), file);
});

void test('--network mainnet installs a fresh mainnet home: mainnet config and mint, RPC note and env, real SOL, commands carry the flag', async () => {
  const install = await harness();
  try {
    const result = install.run(
      { FAKE_DOCTOR_OUTPUT: DOCTOR, GYBLOS_RPC_URL: RPC },
      ['--network', 'mainnet'],
    );
    assert.equal(result.status, 0, result.output);
    assert.match(install.file('config.toml'), /^network = "mainnet"$/m);
    assert.doesNotMatch(install.file('config.toml'), /devnet/);
    assert.match(install.file('config.toml'), /with real SOL\./);
    assert.ok(
      install.calls().includes(SETUP(MAINNET_USDC)),
      install.calls().join('\n'),
    );
    assert.ok(!install.calls().includes(SETUP(DEVNET_USDC)));
    assert.match(
      result.output,
      /Mainnet install: a dependable mainnet RPC is required\./,
    );
    assert.match(result.output, /GYBLOS_RPC_URL/);
    assert.match(result.output, /seller rpc set/);
    assert.match(
      result.output,
      /Creating fresh seller keys for this new mainnet home/,
    );
    const steps = result.stdout.slice(
      result.stdout.indexOf('Next steps, to start selling:'),
    );
    assert.match(
      steps,
      new RegExp(
        `1\\. Send about 0\\.02 SOL \\(real, mainnet\\) to the seller's owner ${OWNER}`,
      ),
    );
    assert.match(steps, /Mainnet has no faucet\./);
    assert.doesNotMatch(result.stdout, /faucet\.solana\.com/);
    assert.match(
      result.stdout,
      new RegExp(
        `To charge for your model later, first send about 0\\.05 SOL \\(real, mainnet\\) to the fee payer ${FEE_PAYER}`,
      ),
    );
    assert.ok(
      steps.includes(
        `GYBLOS_DIR='${install.directory}' sh '${SCRIPT}' --network mainnet publish`,
      ),
      'the printed publish command carries --network mainnet',
    );
    assert.ok(
      result.stdout.includes(
        `GYBLOS_DIR='${install.directory}' sh '${SCRIPT}' --network mainnet update`,
      ),
      'the printed update command carries --network mainnet',
    );
    const env = install.file('seller.env');
    assert.ok(env.includes(`GYBLOS_RPC_URL=${RPC}`), env);
    assert.equal(
      statSync(join(install.directory, 'seller.env')).mode & 0o777,
      0o600,
    );
    assert.equal(result.output.includes(RPC), false);
  } finally {
    await install.cleanup();
  }
});

void test('in mainnet mode config.toml is written before the seller keys are created', async () => {
  const install = await harness();
  try {
    const result = install.run({ FAKE_SETUP_EXIT: '1' }, [
      '--network',
      'mainnet',
    ]);
    assert.equal(result.status, 1, result.output);
    assert.ok(
      install
        .calls()
        .some((call) => call.startsWith('compose run --rm seller setup')),
      'setup ran',
    );
    assert.match(install.file('config.toml'), /^network = "mainnet"$/m);
  } finally {
    await install.cleanup();
  }
});

void test('a second --network mainnet run continues the mainnet home it created', async () => {
  const install = await harness();
  try {
    assert.equal(
      install.run({ FAKE_DOCTOR_OUTPUT: DOCTOR }, ['--network', 'mainnet'])
        .status,
      0,
    );
    const before = install.calls().length;
    const again = install.run({ FAKE_DOCTOR_OUTPUT: DOCTOR }, [
      '--network',
      'mainnet',
    ]);
    assert.equal(again.status, 0, again.output);
    assert.match(again.output, /Continuing the existing mainnet seller home/);
    assert.match(install.file('config.toml'), /^network = "mainnet"$/m);
    assert.ok(install.calls().slice(before).includes(SETUP(MAINNET_USDC)));
  } finally {
    await install.cleanup();
  }
});

void test('--network mainnet still refuses a devnet home, naming GYBLOS_DIR, and changes nothing', async () => {
  const install = await harness();
  try {
    assert.equal(install.run({ FAKE_DOCTOR_OUTPUT: DOCTOR }, DEVNET).status, 0);
    const written = install.file('config.toml');
    const before = install.calls().length;
    const refused = install.run({}, ['--network', 'mainnet']);
    assert.equal(refused.status, 1, refused.output);
    assert.match(refused.stderr, /GYBLOS_DIR/);
    assert.doesNotMatch(refused.stderr, /GYBLOS_HOME/);
    assert.match(refused.stderr, /mainnet|does not reuse or convert/);
    assert.equal(install.file('config.toml'), written);
    assert.match(install.file('config.toml'), /^network = "devnet"$/m);
    assert.ok(!install.calls().slice(before).includes(SETUP(MAINNET_USDC)));
  } finally {
    await install.cleanup();
  }
});

void test('a partial home with files but no mainnet config.toml is refused', async () => {
  const install = await harness();
  try {
    mkdirSync(install.directory, { recursive: true });
    writeFileSync(join(install.directory, 'seller.env'), '# mine\n');
    const refused = install.run({}, ['--network', 'mainnet']);
    assert.equal(refused.status, 1, refused.output);
    assert.match(
      refused.stderr,
      /does not reuse or convert an existing seller home/,
    );
    assert.match(refused.stderr, /GYBLOS_DIR/);
    assert.equal(
      readFileSync(join(install.directory, 'seller.env'), 'utf8'),
      '# mine\n',
    );
  } finally {
    await install.cleanup();
  }
});

void test('a home holding seller key files but no role.json, seller.env or config.toml is refused', async () => {
  const install = await harness();
  try {
    for (const key of [
      'node.key',
      'owner.json',
      'authorizer.json',
      'facilitator.json',
    ]) {
      rmSync(join(install.directory, 'seller'), {
        recursive: true,
        force: true,
      });
      mkdirSync(join(install.directory, 'seller'), { recursive: true });
      writeFileSync(join(install.directory, 'seller', key), 'key\n');
      const before = install.calls().length;
      const refused = install.run({}, ['--network', 'mainnet']);
      assert.equal(refused.status, 1, refused.output, key);
      assert.match(refused.stderr, /does not reuse or convert/, key);
      assert.ok(
        !install
          .calls()
          .slice(before)
          .some((call) => call.includes('setup')),
        `no keys were created for ${key}`,
      );
    }
  } finally {
    await install.cleanup();
  }
});

void test('update runs the real new installer on a mainnet home and keeps it mainnet', async () => {
  const install = await harness({ curl: true, copy: true });
  try {
    assert.equal(
      install.run({ FAKE_DOCTOR_OUTPUT: DOCTOR }, ['--network', 'mainnet'])
        .status,
      0,
    );
    copyFileSync(install.script, join(install.root, 'new-installer.sh'));
    const pinned = spawnSync(
      'sh',
      [
        'scripts/pin-installer.sh',
        NEW_IMAGE,
        join(install.root, 'new-installer.sh'),
      ],
      {
        cwd: REPOSITORY_ROOT,
        encoding: 'utf8',
        env: { PATH: process.env.PATH },
      },
    );
    assert.equal(pinned.status, 0, pinned.stderr);
    const body = readFileSync(join(install.root, 'new-installer.sh'), 'utf8');
    writeFileSync(join(install.release, 'install.sh'), body);
    writeFileSync(
      join(install.release, 'install.sh.sha256'),
      `${createHash('sha256').update(body).digest('hex')}  install.sh\n`,
    );
    writeFileSync(join(install.release, 'install.sh.sigstore.json'), '{}\n');
    const result = install.run(
      { FAKE_DOCTOR_OUTPUT: DOCTOR, GYBLOS_REQUIRE_SIGNATURE: '0' },
      ['--network', 'mainnet', 'update'],
    );
    assert.equal(result.status, 0, result.output);
    assert.match(result.stdout, /Updating to /);
    assert.match(result.stdout, /^The seller is running\./m);
    assert.doesNotMatch(result.output, /reuse or convert/);
    assert.match(install.file('config.toml'), /^network = "mainnet"$/m);
    assert.ok(install.calls().includes(SETUP(MAINNET_USDC)));
  } finally {
    await install.cleanup();
  }
});

void test('--network takes devnet or mainnet once, and the usage says so', async () => {
  const install = await harness();
  try {
    for (const args of [
      ['--network', 'testnet'],
      ['--network'],
      ['--network', 'mainnet', 'bogus'],
      ['publish', '--network', 'mainnet'],
      ['--network', 'devnet', '--network', 'mainnet'],
    ]) {
      const result = install.run({}, args);
      assert.equal(result.status, 1, args.join(' '));
      assert.match(result.stderr, USAGE, args.join(' '));
    }
    assert.match(
      install.run({}, ['--network', 'testnet']).stderr,
      /Unknown network 'testnet'\./,
    );
    assert.match(
      install.run({}, ['--network', 'devnet', '--network', 'mainnet']).stderr,
      /Repeated --network/,
    );
  } finally {
    await install.cleanup();
  }
});

void test('--network devnet is the unchanged default install', async () => {
  const install = await harness();
  try {
    const result = install.run(
      { FAKE_DOCTOR_OUTPUT: DOCTOR, GYBLOS_RPC_URL: RPC },
      ['--network', 'devnet'],
    );
    assert.equal(result.status, 0, result.output);
    assert.match(install.file('config.toml'), /^network = "devnet"$/m);
    assert.match(install.file('config.toml'), /with devnet SOL\./);
    assert.ok(install.calls().includes(SETUP(DEVNET_USDC)));
    assert.match(result.stdout, /https:\/\/faucet\.solana\.com, choose devnet/);
    assert.match(
      result.stdout,
      new RegExp(
        `1\\. Send about 0\\.02 devnet SOL to the seller's owner ${OWNER}`,
      ),
    );
    assert.doesNotMatch(result.stdout, /dependable mainnet RPC/);
    assert.doesNotMatch(install.file('seller.env'), /GYBLOS_RPC_URL/);
  } finally {
    await install.cleanup();
  }
});

void test('a devnet run on a mainnet home is refused and says to pass --network mainnet', async () => {
  const install = await harness();
  try {
    assert.equal(
      install.run({ FAKE_DOCTOR_OUTPUT: DOCTOR }, ['--network', 'mainnet'])
        .status,
      0,
    );
    const before = install.calls().length;
    const result = install.run({ FAKE_DOCTOR_OUTPUT: DOCTOR }, DEVNET);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /--network mainnet/);
    assert.ok(
      !install
        .calls()
        .slice(before)
        .some((call) => call.includes('setup')),
      'no keys were created',
    );
    assert.match(install.file('config.toml'), /^network = "mainnet"$/m);
  } finally {
    await install.cleanup();
  }
});

void test('the home network is read only from the [node] table', async () => {
  const install = await harness();
  try {
    mkdirSync(install.directory, { recursive: true });
    writeFileSync(join(install.directory, 'compose.yaml'), 'services: {}\n');
    writeFileSync(
      join(install.directory, 'config.toml'),
      'version = 1\n\n[stray]\nnetwork = "mainnet"\n\n[node]\nnetwork = "devnet"\n',
    );
    const refused = install.run({}, ['--network', 'mainnet']);
    assert.equal(refused.status, 1, refused.output);
    assert.match(refused.stderr, /only continues in a seller home/);
    writeFileSync(
      join(install.directory, 'config.toml'),
      'version = 1\n\n[node]\nnetwork = "mainnet"\n\n[discovery]\npublish = false\nnetwork = "devnet"\n',
    );
    const continued = install.run({ FAKE_DOCTOR_OUTPUT: DOCTOR }, [
      '--network',
      'mainnet',
    ]);
    assert.equal(continued.status, 0, continued.output);
    assert.match(
      continued.stdout,
      /Continuing the existing mainnet seller home/,
    );
    writeFileSync(
      join(install.directory, 'config.toml'),
      'version = 1\n\n[ node ]\nnetwork = "mainnet"\n',
    );
    const spaced = install.run({ FAKE_DOCTOR_OUTPUT: DOCTOR }, [
      '--network',
      'mainnet',
    ]);
    assert.equal(spaced.status, 0, spaced.output);
    assert.match(spaced.stdout, /Continuing the existing mainnet seller home/);
  } finally {
    await install.cleanup();
  }
});
