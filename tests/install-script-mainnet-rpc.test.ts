import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { harness } from './support/install-harness';
import { nativeHarness } from './support/install-native-harness';

const OWNER = '11111111111111111111111111111112';
const FEE_PAYER = '11111111111111111111111111111113';
const DOCTOR = `Seller doctor (read-only)\n  OK    config\nSeller identity (public; \`gyblos seller register\` enrolls it in discovery):\n  nodeId  ${'a'.repeat(64)}\n  owner   ${OWNER}\n  fee payer  ${FEE_PAYER}  (pays channel transactions once an offer has a price; send it about 0.05 devnet SOL first)\nResult: READY`;
const RPC = 'https://rpc.example.com/v1?key=secret123';
const RPC2 = 'https://other.example.com/v2?key=other456';
const REMOTE_HTTP = 'http://rpc.example.com/v1?key=secret123';

void test('in mainnet mode an invalid GYBLOS_RPC_URL stops before anything is written', async () => {
  const install = await harness();
  try {
    for (const url of [
      'ftp://rpc.example.com',
      'https://rpc.example.com/a&b',
    ]) {
      const result = install.run({ GYBLOS_RPC_URL: url }, [
        '--network',
        'mainnet',
      ]);
      assert.equal(result.status, 1, url);
      assert.match(result.stderr, /GYBLOS_RPC_URL/);
      assert.equal(
        existsSync(join(install.directory, 'config.toml')),
        false,
        url,
      );
      assert.equal(
        existsSync(join(install.directory, 'seller.env')),
        false,
        url,
      );
    }
  } finally {
    await install.cleanup();
  }
});

void test('a rerun with a corrected GYBLOS_RPC_URL replaces the saved value after a rejected setup', async () => {
  const install = await harness();
  try {
    const failed = install.run(
      { FAKE_DOCTOR_OUTPUT: DOCTOR, FAKE_SETUP_EXIT: '1', GYBLOS_RPC_URL: RPC },
      ['--network', 'mainnet'],
    );
    assert.equal(failed.status, 1, failed.output);
    assert.ok(install.file('seller.env').includes(`GYBLOS_RPC_URL=${RPC}`));
    const again = install.run(
      { FAKE_DOCTOR_OUTPUT: DOCTOR, GYBLOS_RPC_URL: RPC2 },
      ['--network', 'mainnet'],
    );
    assert.equal(again.status, 0, again.output);
    const after = install.file('seller.env');
    assert.ok(after.includes(`GYBLOS_RPC_URL=${RPC2}`), after);
    assert.ok(!after.includes(`GYBLOS_RPC_URL=${RPC}`), after);
    assert.match(again.stdout, /Updated GYBLOS_RPC_URL/);
    assert.equal(again.output.includes(RPC2), false);
    assert.equal(
      statSync(join(install.directory, 'seller.env')).mode & 0o777,
      0o600,
    );
  } finally {
    await install.cleanup();
  }
});

void test('resuming a mainnet home whose seller.env lacks GYBLOS_RPC_URL adds it on a new line, mode 0600, unprinted', async () => {
  const install = await harness();
  try {
    assert.equal(
      install.run({ FAKE_DOCTOR_OUTPUT: DOCTOR }, ['--network', 'mainnet'])
        .status,
      0,
    );
    writeFileSync(
      join(install.directory, 'seller.env'),
      '# settings without a trailing newline',
    );
    const again = install.run(
      { FAKE_DOCTOR_OUTPUT: DOCTOR, GYBLOS_RPC_URL: RPC2 },
      ['--network', 'mainnet'],
    );
    assert.equal(again.status, 0, again.output);
    const after = install.file('seller.env');
    assert.match(after, /^# settings without a trailing newline$/m, after);
    assert.match(
      after,
      new RegExp(`^GYBLOS_RPC_URL=${RPC2.replaceAll('?', '\\?')}$`, 'm'),
      after,
    );
    assert.ok(!after.includes('newlineGYBLOS_RPC_URL'), after);
    assert.equal(
      statSync(join(install.directory, 'seller.env')).mode & 0o777,
      0o600,
    );
    assert.match(again.stdout, /Added GYBLOS_RPC_URL/);
    assert.equal(again.output.includes(RPC2), false);
  } finally {
    await install.cleanup();
  }
});

void test('a rerun on a home whose seller role already exists saves the new GYBLOS_RPC_URL as the seller RPC, unprinted', async () => {
  const install = await harness();
  try {
    const first = install.run(
      { FAKE_DOCTOR_OUTPUT: DOCTOR, GYBLOS_RPC_URL: RPC },
      ['--network', 'mainnet'],
    );
    assert.equal(first.status, 0, first.output);
    assert.ok(
      !install
        .calls()
        .includes('compose run -T --rm seller gyblos seller rpc set'),
      'a fresh install does not run seller rpc set',
    );
    const before = install.calls().length;
    const again = install.run(
      { FAKE_DOCTOR_OUTPUT: DOCTOR, GYBLOS_RPC_URL: RPC2 },
      ['--network', 'mainnet'],
    );
    assert.equal(again.status, 0, again.output);
    const calls = install.calls().slice(before);
    assert.ok(
      calls.includes('compose run -T --rm seller gyblos seller rpc'),
      calls.join('\n'),
    );
    assert.ok(
      calls.includes('compose run -T --rm seller gyblos seller rpc set'),
      calls.join('\n'),
    );
    assert.match(again.stdout, /Updated GYBLOS_RPC_URL/);
    assert.ok(install.file('seller.env').includes(`GYBLOS_RPC_URL=${RPC2}`));
    assert.equal(again.output.includes(RPC2), false);
  } finally {
    await install.cleanup();
  }
});

void test("a rerun whose GYBLOS_RPC_URL already is the seller's saved RPC does not fail", async () => {
  const install = await harness();
  try {
    assert.equal(
      install.run({ FAKE_DOCTOR_OUTPUT: DOCTOR, GYBLOS_RPC_URL: RPC }, [
        '--network',
        'mainnet',
      ]).status,
      0,
    );
    const again = install.run(
      {
        FAKE_DOCTOR_OUTPUT: DOCTOR,
        GYBLOS_RPC_URL: RPC,
        FAKE_RPC_SET_STALE: '1',
      },
      ['--network', 'mainnet'],
    );
    assert.equal(again.status, 0, again.output);
    assert.match(again.stdout, /already is this run's GYBLOS_RPC_URL/);
    assert.equal(again.output.includes(RPC), false);
  } finally {
    await install.cleanup();
  }
});

void test('under a terminal a rerun with an existing role applies the env RPC without prompting (-T, stdin closed)', async (t) => {
  const install = await harness();
  try {
    assert.equal(
      install.run({ FAKE_DOCTOR_OUTPUT: DOCTOR, GYBLOS_RPC_URL: RPC }, [
        '--network',
        'mainnet',
      ]).status,
      0,
    );
    const pty = install.runPty(
      { FAKE_DOCTOR_OUTPUT: DOCTOR, GYBLOS_RPC_URL: RPC2, GYBLOS_GUIDED: '0' },
      ['--network', 'mainnet'],
    );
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
      !install.calls().some((call) => call.startsWith('rpc set prompted=')),
      install.calls().join('\n'),
    );
    assert.ok(
      install
        .calls()
        .includes('compose run -T --rm seller gyblos seller rpc set'),
      install.calls().join('\n'),
    );
    assert.ok(install.file('seller.env').includes(`GYBLOS_RPC_URL=${RPC2}`));
    assert.equal(pty.output.includes(RPC2), false);
  } finally {
    await install.cleanup();
  }
});

void test('an unreadable seller.env is never replaced on a mainnet rerun', async () => {
  const install = await harness();
  try {
    assert.equal(
      install.run({ FAKE_DOCTOR_OUTPUT: DOCTOR }, ['--network', 'mainnet'])
        .status,
      0,
    );
    const path = join(install.directory, 'seller.env');
    const original = readFileSync(path, 'utf8');
    chmodSync(path, 0o000);
    const rerun = install.run(
      { FAKE_DOCTOR_OUTPUT: DOCTOR, GYBLOS_RPC_URL: RPC2 },
      ['--network', 'mainnet'],
    );
    chmodSync(path, 0o600);
    assert.equal(rerun.status, 1, rerun.output);
    assert.match(rerun.stderr, /cannot read .*seller\.env/);
    assert.equal(readFileSync(path, 'utf8'), original);
  } finally {
    await install.cleanup();
  }
});

void test('mainnet install refuses a remote plain-http GYBLOS_RPC_URL before anything is written, naming the setting and never the value', async () => {
  const install = await harness();
  try {
    const result = install.run({ GYBLOS_RPC_URL: REMOTE_HTTP }, [
      '--network',
      'mainnet',
    ]);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /GYBLOS_RPC_URL/);
    assert.match(result.stderr, /localhost/);
    assert.equal(result.stderr.includes('secret123'), false);
    assert.equal(existsSync(join(install.directory, 'config.toml')), false);
    assert.equal(existsSync(join(install.directory, 'seller.env')), false);
  } finally {
    await install.cleanup();
  }
});

void test('mainnet install refuses an http URL whose host is not loopback, even with a backslash or a non-numeric port', async () => {
  const install = await nativeHarness();
  try {
    for (const url of [
      'http://evil.example\\@localhost',
      'http://localhost:evil.example',
      'http://127.0.0.1:evil',
      'http://localhost\\@evil.com',
      'http://[::1]\\x',
    ]) {
      const result = install.run({ GYBLOS_RPC_URL: url }, [
        '--network',
        'mainnet',
      ]);
      assert.equal(result.status, 1, url);
      assert.match(
        result.stderr,
        /GYBLOS_RPC_URL over http:\/\/ must name localhost/,
        url,
      );
      assert.equal(
        existsSync(join(install.directory, 'seller.env')),
        false,
        url,
      );
    }
  } finally {
    await install.cleanup();
  }
});
