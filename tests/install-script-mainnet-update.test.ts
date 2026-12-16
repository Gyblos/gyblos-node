import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { harness, SCRIPT } from './support/install-harness';

const OWNER = '11111111111111111111111111111112';
const FEE_PAYER = '11111111111111111111111111111113';
const DOCTOR = `Seller doctor (read-only)\n  OK    config\nSeller identity (public; \`gyblos seller register\` enrolls it in discovery):\n  nodeId  ${'a'.repeat(64)}\n  owner   ${OWNER}\n  fee payer  ${FEE_PAYER}  (pays channel transactions once an offer has a price; send it about 0.05 devnet SOL first)\nResult: READY`;
const serveSameRelease = (install: { release: string }) => {
  const body = readFileSync(SCRIPT, 'utf8');
  writeFileSync(join(install.release, 'install.sh'), body);
  writeFileSync(
    join(install.release, 'install.sh.sha256'),
    `${createHash('sha256').update(body).digest('hex')}  install.sh\n`,
  );
  writeFileSync(join(install.release, 'install.sh.sigstore.json'), '{}\n');
};

void test('a mainnet update whose new installer pins the current release continues a mainnet home', async () => {
  const install = await harness({ curl: true, copy: true });
  try {
    assert.equal(
      install.run({ FAKE_DOCTOR_OUTPUT: DOCTOR }, ['--network', 'mainnet'])
        .status,
      0,
    );
    serveSameRelease(install);
    const result = install.run(
      { FAKE_DOCTOR_OUTPUT: DOCTOR, GYBLOS_REQUIRE_SIGNATURE: '0' },
      ['--network', 'mainnet', 'update'],
    );
    assert.equal(result.status, 0, result.output);
    assert.match(result.stdout, /already pins the latest release/);
    assert.match(result.stdout, /Continuing the existing mainnet seller home/);
    assert.doesNotMatch(result.stdout, /Creating fresh seller keys/);
  } finally {
    await install.cleanup();
  }
});

void test('a mainnet update on a devnet home is refused on the same-release path, keys untouched', async () => {
  const install = await harness({ curl: true, copy: true });
  try {
    assert.equal(
      install.run({ FAKE_DOCTOR_OUTPUT: DOCTOR }, ['--network', 'devnet'])
        .status,
      0,
    );
    serveSameRelease(install);
    const before = install.calls().length;
    const result = install.run({ GYBLOS_REQUIRE_SIGNATURE: '0' }, [
      '--network',
      'mainnet',
      'update',
    ]);
    assert.equal(result.status, 1, result.output);
    assert.match(
      result.output,
      /only continues in a seller home|does not reuse or convert/,
    );
    assert.ok(
      !install
        .calls()
        .slice(before)
        .some((call) => call.includes('setup')),
      'no keys were created',
    );
    assert.match(install.file('config.toml'), /^network = "devnet"$/m);
  } finally {
    await install.cleanup();
  }
});

void test('a devnet update on a mainnet home is refused, keys untouched', async () => {
  const install = await harness({ curl: true, copy: true });
  try {
    assert.equal(
      install.run({ FAKE_DOCTOR_OUTPUT: DOCTOR }, ['--network', 'mainnet'])
        .status,
      0,
    );
    serveSameRelease(install);
    const before = install.calls().length;
    const result = install.run(
      { FAKE_DOCTOR_OUTPUT: DOCTOR, GYBLOS_REQUIRE_SIGNATURE: '0' },
      ['--network', 'devnet', 'update'],
    );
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
