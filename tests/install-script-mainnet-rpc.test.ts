import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { harness } from './support/install-harness';

const OWNER = '11111111111111111111111111111112';
const FEE_PAYER = '11111111111111111111111111111113';
const DOCTOR = `Seller doctor (read-only)\n  OK    config\nSeller identity (public; \`gyblos seller register\` enrolls it in discovery):\n  nodeId  ${'a'.repeat(64)}\n  owner   ${OWNER}\n  fee payer  ${FEE_PAYER}  (pays channel transactions once an offer has a price; send it about 0.05 devnet SOL first)\nResult: READY`;
const RPC = 'https://rpc.example.com/v1?key=secret123';
const RPC2 = 'https://other.example.com/v2?key=other456';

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

void test('resuming with a different GYBLOS_RPC_URL keeps the existing seller.env value and says so', async () => {
  const install = await harness();
  try {
    assert.equal(
      install.run({ FAKE_DOCTOR_OUTPUT: DOCTOR, GYBLOS_RPC_URL: RPC }, [
        '--network',
        'mainnet',
      ]).status,
      0,
    );
    const written = install.file('seller.env');
    assert.ok(written.includes(`GYBLOS_RPC_URL=${RPC}`), written);
    const again = install.run(
      { FAKE_DOCTOR_OUTPUT: DOCTOR, GYBLOS_RPC_URL: RPC2 },
      ['--network', 'mainnet'],
    );
    assert.equal(again.status, 0, again.output);
    assert.equal(install.file('seller.env'), written);
    assert.match(again.stdout, /Kept existing .*seller\.env/);
    assert.match(again.stdout, /GYBLOS_RPC_URL is kept/);
    assert.equal(again.output.includes(RPC2), false);
  } finally {
    await install.cleanup();
  }
});

void test('resuming a mainnet home whose seller.env lacks GYBLOS_RPC_URL adds it, mode 0600, unprinted', async () => {
  const install = await harness();
  try {
    assert.equal(
      install.run({ FAKE_DOCTOR_OUTPUT: DOCTOR }, ['--network', 'mainnet'])
        .status,
      0,
    );
    const before = install.file('seller.env');
    assert.doesNotMatch(before, /GYBLOS_RPC_URL/);
    const again = install.run(
      { FAKE_DOCTOR_OUTPUT: DOCTOR, GYBLOS_RPC_URL: RPC2 },
      ['--network', 'mainnet'],
    );
    assert.equal(again.status, 0, again.output);
    const after = install.file('seller.env');
    assert.ok(after.startsWith(before), after);
    assert.ok(after.includes(`GYBLOS_RPC_URL=${RPC2}`), after);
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
