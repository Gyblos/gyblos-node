// install.sh after a successful install prints the steps from a running seller to a listed one (fund the
// owner it read from doctor, register with the invite, publish), and `sh install.sh publish|unpublish`
// flips publish in the installed config.toml, validates it and recreates the seller, restoring the file
// when validation fails. Offline, against the fake docker of install-harness.ts.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { DEVNET_USDC, MAINNET_USDC } from '@gyblos/config';

import { harness, SCRIPT } from './support/install-harness';
import { FAKE_SECRET } from './support/node-config-fixtures';

// A synthetic owner in doctor's output format; only public identity is printed by doctor.
const OWNER = '11111111111111111111111111111112';
const FEE_PAYER = '11111111111111111111111111111113';
const DOCTOR = `Seller doctor (read-only)\n  OK    config\nSeller identity (public; \`gyblos seller register\` enrolls it in discovery):\n  nodeId  ${'a'.repeat(64)}\n  owner   ${OWNER}\n  fee payer  ${FEE_PAYER}  (pays channel transactions once an offer has a price; send it about 0.05 devnet SOL first)\nResult: READY`;
const VALIDATE =
  'compose run --rm seller gyblos config validate --config /config/config.toml';
const RECREATE = 'compose up -d --force-recreate seller';

void test('after installing it prints the steps to start selling, with the owner to fund', async () => {
  const install = await harness();
  try {
    const result = install.run({
      GYBLOS_RELAY_TOKEN: FAKE_SECRET,
      FAKE_DOCTOR_OUTPUT: DOCTOR,
    });
    assert.equal(result.status, 0, result.output);
    assert.ok(result.stdout.includes(DOCTOR), 'doctor output is shown');
    const steps = result.stdout.slice(
      result.stdout.indexOf('Next steps, to start selling:'),
    );
    assert.match(
      steps,
      new RegExp(
        `1\\. Send about 0\\.02 devnet SOL to the seller's owner ${OWNER}\n`,
      ),
    );
    assert.match(steps, /https:\/\/faucet\.solana\.com, choose devnet/);
    // A seller starting from zero learns both SOL needs at install, even with only free offers.
    assert.match(
      result.stdout,
      new RegExp(
        `To charge for your model later, first send about 0\\.05 devnet SOL to the fee payer ${FEE_PAYER}`,
      ),
    );
    assert.match(result.stdout, /A free seller never needs it\./);
    assert.ok(
      result.stdout.includes(
        `cd '${install.directory}' && docker compose run --rm seller gyblos doctor --online`,
      ),
      'the suggested doctor command must work even if the seller container stopped',
    );
    assert.match(
      steps,
      /2\. Register with the gyb_ invite code from your invitation/,
    );
    assert.ok(
      steps.includes(
        `cd '${install.directory}' && docker compose exec seller gyblos seller register`,
      ),
    );
    // The harness installs outside ~/gyblos-seller, so the command names the directory.
    assert.ok(
      steps.includes(
        `GYBLOS_DIR='${install.directory}' sh '${SCRIPT}' publish`,
      ),
    );
    // Once publishing is on (here with CRLF line endings and a comment), a rerun only says how to check.
    writeFileSync(
      join(install.directory, 'config.toml'),
      install
        .file('config.toml')
        .replace(/^publish = false$/m, 'publish=true # listed')
        .replaceAll('\n', '\r\n'),
    );
    const rerun = install.run({ FAKE_DOCTOR_OUTPUT: DOCTOR });
    assert.equal(rerun.status, 0, rerun.output);
    assert.doesNotMatch(rerun.stdout, /Next steps/);
    assert.match(
      rerun.stdout,
      /Publishing is on\. Check that the index lists it:/,
    );
    assert.match(rerun.stdout, new RegExp(`fee payer ${FEE_PAYER}`));
  } finally {
    await install.cleanup();
  }
});

void test('publish and unpublish flip publish in config.toml, validate it and recreate the seller', async () => {
  const install = await harness();
  try {
    assert.equal(install.run({ GYBLOS_RELAY_TOKEN: FAKE_SECRET }).status, 0);
    const written = install.file('config.toml');
    const inode = statSync(join(install.directory, 'config.toml')).ino;
    const before = install.calls().length;
    const on = install.run({}, ['publish']);
    assert.equal(on.status, 0, on.output);
    assert.equal(
      install.file('config.toml'),
      written.replace(/^publish = false$/m, 'publish = true'),
    );
    // Rewritten in place: the running container keeps its bind mount.
    assert.equal(statSync(join(install.directory, 'config.toml')).ino, inode);
    assert.deepEqual(
      install
        .calls()
        .slice(before)
        .filter((call) => call.startsWith('compose')),
      ['compose version --short', VALIDATE, RECREATE],
    );
    assert.match(
      on.stdout,
      /^Publishing is on: the index lists this seller within about two minutes, once it is registered\.$/m,
    );
    const again = install.run({}, ['publish']);
    assert.equal(again.status, 0, again.output);
    assert.equal(
      install.file('config.toml'),
      written.replace(/^publish = false$/m, 'publish = true'),
    );
    const off = install.run({}, ['unpublish']);
    assert.equal(off.status, 0, off.output);
    assert.equal(install.file('config.toml'), written);
    assert.match(
      off.stdout,
      /^Publishing is off: the index withdraws this seller/m,
    );
  } finally {
    await install.cleanup();
  }
});

void test('publish restores config.toml when the change does not validate, and refuses what it cannot change', async () => {
  const install = await harness();
  try {
    const missing = install.run({}, ['publish']);
    assert.equal(missing.status, 1);
    assert.match(
      missing.stderr,
      /No installed seller in .*: run sh install\.sh first/,
    );
    assert.equal(install.run({ GYBLOS_RELAY_TOKEN: FAKE_SECRET }).status, 0);
    const written = install.file('config.toml');
    const before = install.calls().length;
    const interrupted = install.run({ FAKE_VALIDATE_INTERRUPT: '1' }, [
      'publish',
    ]);
    assert.equal(interrupted.status, 130, interrupted.output);
    assert.equal(install.file('config.toml'), written);
    const invalid = install.run({ FAKE_VALIDATE_EXIT: '1' }, ['publish']);
    assert.equal(invalid.status, 1);
    assert.match(
      invalid.stderr,
      /not valid with that change; it was left as it was/,
    );
    assert.equal(install.file('config.toml'), written);
    assert.ok(!install.calls().slice(before).includes(RECREATE));
    writeFileSync(
      join(install.directory, 'config.toml'),
      written.replace(/^publish = false$/m, 'publish=false'),
    );
    const handEdited = install.run({}, ['publish']);
    assert.equal(handEdited.status, 1);
    assert.match(
      handEdited.stderr,
      /no single "publish = true" or "publish = false" line/,
    );
    for (const args of [['publish', 'now'], ['list']]) {
      const usage = install.run({}, args);
      assert.equal(usage.status, 1, args.join(' '));
      assert.match(
        usage.stderr,
        /Usage: sh install\.sh \[--network devnet\|mainnet\] \[publish\|unpublish\|update\]/,
        args.join(' '),
      );
    }
  } finally {
    await install.cleanup();
  }
});

const SETUP = (mint: string) =>
  `compose run --rm seller setup --role seller --mint ${mint}`;
const USAGE =
  /Usage: sh install\.sh \[--network devnet\|mainnet\] \[publish\|unpublish\|update\]/;

void test('the installer pins the canonical USDC mints of packages/config/src/network.ts', () => {
  const installer = readFileSync(SCRIPT, 'utf8');
  const value = (name: string) =>
    installer.match(new RegExp(`^${name}=(.+)$`, 'm'))?.[1];
  assert.equal(value('MINT'), DEVNET_USDC);
  assert.equal(value('MAINNET_MINT'), MAINNET_USDC);
});

void test('--network mainnet installs a fresh mainnet home with mainnet config, mint, RPC note and real SOL steps', async () => {
  const install = await harness();
  try {
    const result = install.run({ FAKE_DOCTOR_OUTPUT: DOCTOR }, [
      '--network',
      'mainnet',
    ]);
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
  } finally {
    await install.cleanup();
  }
});

void test('--network mainnet refuses an existing seller home and changes nothing', async () => {
  const install = await harness();
  try {
    assert.equal(install.run({ FAKE_DOCTOR_OUTPUT: DOCTOR }).status, 0);
    const written = install.file('config.toml');
    const before = install.calls().length;
    const refused = install.run({}, ['--network', 'mainnet']);
    assert.equal(refused.status, 1, refused.output);
    assert.match(
      refused.stderr,
      /does not reuse or convert an existing seller home/,
    );
    assert.equal(install.file('config.toml'), written);
    assert.match(install.file('config.toml'), /^network = "devnet"$/m);
    assert.equal(install.calls().length, before);
    assert.ok(!install.calls().includes(SETUP(MAINNET_USDC)));
  } finally {
    await install.cleanup();
  }
  const native = await harness();
  try {
    mkdirSync(join(native.root, '.gyblos', 'app'), { recursive: true });
    const refused = native.run({}, ['--network', 'mainnet']);
    assert.equal(refused.status, 1, refused.output);
    assert.match(
      refused.stderr,
      /does not reuse or convert an existing seller home/,
    );
    assert.deepEqual(native.calls(), []);
  } finally {
    await native.cleanup();
  }
});

void test('--network takes devnet or mainnet only, and the usage says so', async () => {
  const install = await harness();
  try {
    for (const args of [
      ['--network', 'testnet'],
      ['--network'],
      ['--network', 'mainnet', 'bogus'],
      ['publish', '--network', 'mainnet'],
    ]) {
      const result = install.run({}, args);
      assert.equal(result.status, 1, args.join(' '));
      assert.match(result.stderr, USAGE, args.join(' '));
    }
    assert.match(
      install.run({}, ['--network', 'testnet']).stderr,
      /Unknown network 'testnet'\./,
    );
  } finally {
    await install.cleanup();
  }
});

void test('--network devnet is the unchanged default install', async () => {
  const install = await harness();
  try {
    const result = install.run({ FAKE_DOCTOR_OUTPUT: DOCTOR }, [
      '--network',
      'devnet',
    ]);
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
  } finally {
    await install.cleanup();
  }
});
