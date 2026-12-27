import assert from 'node:assert/strict';
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { homeLayout, ROLE_FILES } from '@gyblos/config';
import {
  DOCTOR_CHECKS,
  DOCTOR_CODES,
  DOCTOR_STATUS,
  NODE_CONFIG_ISSUE_CODES,
  NODE_ERROR_CODES,
} from '@gyblos/node/constants';
import { NodeError } from '@gyblos/node/errors';
import { parseNodeConfig } from '@gyblos/node/node-config';
import { resolveNodeConfig } from '@gyblos/node/node-config-resolve';
import { sellerDoctor } from '@gyblos/node/seller-doctor';
import * as seller from '@gyblos/node/seller-settings';
import { restrictDirectory } from '@gyblos/runtime/windows-acl';
import { RELAY_CONFIGURATION_CODES } from '@gyblos/transport-iroh/constants';

import { HTTPS_TEST_ORIGIN, peerCredentials } from './support/https-peer';
import {
  BASE,
  FAKE_SECRET,
  FREE_SELLER_OFFER,
} from './support/node-config-fixtures';

const transport = BASE + FREE_SELLER_OFFER + '[transport]\n';
const originSetting = 'https_origin = "' + HTTPS_TEST_ORIGIN + '"\n';
const https = transport + 'mode = "https"\n' + originSetting;
const both = transport + 'mode = "both"\n' + originSetting;

function config(source = https) {
  const result = parseNodeConfig(source);
  assert.ok(result.ok, JSON.stringify(result));
  return result.config;
}

void test('seller transport defaults to Iroh with or without the transport table', () => {
  for (const source of [
    BASE + FREE_SELLER_OFFER,
    transport,
    transport + 'mode = "iroh"',
  ]) {
    const settings = seller.sellerSettings(config(source), {});
    assert.equal(settings.transportMode, 'iroh');
    assert.equal(settings.https, undefined);
  }
});

void test('both listeners share the seller settings and keep independent socket and relay choices', () => {
  const file = config(
    both + 'bind = "127.0.0.1:0"\nhttps_bind = "[::1]:4443"\n',
  );
  const settings = seller.sellerSettings(file, {
    GYBLOS_IROH_EXTERNAL_ADDR: '192.0.2.3:1234',
    GYBLOS_RELAY_TOKEN: FAKE_SECRET,
  });
  assert.equal(settings.transportMode, 'both');
  assert.equal(settings.irohBind, '127.0.0.1:0');
  assert.equal(settings.irohExternalAddress, '192.0.2.3:1234');
  assert.equal(settings.relayEnvironment.GYBLOS_RELAY_TOKEN, FAKE_SECRET);
  assert.deepEqual(settings.https, {
    origin: HTTPS_TEST_ORIGIN,
    host: '::1',
    port: 4443,
  });
  assert.equal(settings.publication, undefined);
  assert.throws(() => seller.sellerSettings(file, { GYBLOS_RELAY_ONLY: '1' }), {
    code: NODE_ERROR_CODES.NODE_CONFIG_INVALID,
  });
});

void test('HTTPS is opt-in, private by default and does not retain the Iroh token', () => {
  const file = config();
  const settings = seller.sellerSettings(file, {
    GYBLOS_RELAY_TOKEN: FAKE_SECRET,
  });
  assert.equal(settings.transportMode, 'https');
  assert.deepEqual(settings.https, {
    origin: HTTPS_TEST_ORIGIN,
    host: '127.0.0.1',
    port: 8443,
  });
  assert.equal(settings.publication, undefined);
  assert.equal(JSON.stringify(settings).includes(FAKE_SECRET), false);
  assert.ok(
    seller.sellerSettings(file, { GYBLOS_DISCOVERY_PUBLISH: '1' }).publication,
  );
  const published = config(https + '[discovery]\npublish = true\n');
  assert.ok(seller.sellerSettings(published, {}).publication);
  assert.equal(
    seller.sellerSettings(published, { GYBLOS_DISCOVERY_PUBLISH: '0' })
      .publication,
    undefined,
  );
});

void test('HTTPS accepts literal IPv4 and bracketed IPv6 listeners at both port bounds', () => {
  for (const [bind, host, port] of [
    ['[::1]:1', '::1', 1],
    ['0.0.0.0:65535', '0.0.0.0', 65535],
  ] as const) {
    const file = config(https + 'https_bind = "' + bind + '"');
    assert.deepEqual(seller.sellerSettings(file, {}).https, {
      origin: HTTPS_TEST_ORIGIN,
      host,
      port,
    });
  }
});

void test('invalid HTTPS settings fail closed and never echo an endpoint or a secret', () => {
  for (const source of [
    transport + originSetting,
    transport + 'mode = "iroh"\n' + originSetting,
    transport + 'mode = "https"\n',
    transport + 'mode = "both"\n',
    transport + 'mode = "unknown"\n',
    both + 'relay_only = true\nexternal_addr = "192.0.2.3:443"',
    both + 'relay_only = true',
    transport + 'https_bind = "127.0.0.1:8080"',
    ...[
      'http://infer.example.com',
      'https://127.0.0.1',
      'https://infer.example.com:8443',
      'https://infer.example.com/path',
      'https://' + FAKE_SECRET + '@infer.example.com',
      'https://infer.local',
    ].map(
      (origin) => transport + 'mode = "https"\nhttps_origin = "' + origin + '"',
    ),
    ...[
      '127.0.0.1:0',
      '127.0.0.1:65536',
      '[::1]:-1',
      'localhost:443',
      '::1:443',
      '[fe80::1%en0]:443',
    ].map((bind) => https + 'https_bind = "' + bind + '"'),
    ...[
      'bind = "127.0.0.1:0"',
      'external_addr = "192.0.2.3:443"',
      'relay_only = true',
      'relay_only = false',
    ].map((setting) => https + setting),
  ]) {
    const result = parseNodeConfig(source);
    assert.equal(result.ok, false);
    const output = JSON.stringify(result);
    assert.equal(output.includes(FAKE_SECRET), false);
    assert.equal(output.includes('infer.example.com'), false);
    assert.equal(output.includes('UNKNOWN_KEY'), false);
  }
});

void test('a relay-only environment cannot disclose an HTTPS seller origin in dual mode', () => {
  assert.equal(
    resolveNodeConfig({ file: config(both), env: { GYBLOS_RELAY_ONLY: '1' } })
      .ok,
    false,
  );
});

void test('an invalid mode yields one safe error instead of a second missing-mode error', () => {
  const result = parseNodeConfig(
    transport + 'mode = "' + FAKE_SECRET + '"\n' + originSetting,
  );
  assert.equal(result.ok, false);
  assert.deepEqual(result.issues, [
    { code: NODE_CONFIG_ISSUE_CODES.INVALID_VALUE, path: 'transport.mode' },
  ]);
});

void test('HTTPS never silently mixes with Iroh environment or flag overrides', () => {
  const file = config();
  for (const env of [
    { GYBLOS_IROH_BIND: '127.0.0.1:0' },
    { GYBLOS_IROH_EXTERNAL_ADDR: '192.0.2.3:443' },
    { GYBLOS_RELAY_ONLY: '1' },
  ]) {
    assert.equal(resolveNodeConfig({ file, env }).ok, false);
    assert.throws(() => seller.sellerSettings(file, env), {
      code: NODE_ERROR_CODES.NODE_CONFIG_INVALID,
    });
  }
  assert.equal(
    resolveNodeConfig({ file, env: {}, flags: { relayOnly: true } }).ok,
    false,
  );
});

void test('programmatic seller settings require an explicit HTTPS mode and endpoint together', () => {
  const file = config(transport);
  const endpoint = { origin: HTTPS_TEST_ORIGIN, host: '127.0.0.1', port: 8443 };
  for (const choice of [
    { https: endpoint },
    { mode: 'iroh', https: endpoint },
    { mode: 'https' },
    { mode: 'both' },
  ] as const)
    assert.throws(
      () => seller.sellerSettings({ ...file, transport: choice }, {}),
      { code: NODE_ERROR_CODES.NODE_CONFIG_INVALID },
    );
});

async function fixture(t: TestContext, source = https) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'gyb-seller-https-')),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const environment = {
    GYBLOS_HOME: root,
    GYBLOS_RELAY_TOKEN: FAKE_SECRET + ' ',
  };
  const layout = homeLayout(environment);
  const role = layout.roles.seller;
  await mkdir(role, { mode: 0o700 });
  if (process.platform === 'win32') await restrictDirectory(role);
  await mkdir(layout.artifacts.tokenizer, { recursive: true });
  const cert = join(role, 'tls-cert.pem');
  const key = join(role, 'tls-key.pem');
  const credentials = await peerCredentials(root);
  await writeFile(cert, credentials.cert, { mode: 0o600 });
  await writeFile(key, credentials.key, { mode: 0o600 });
  await writeFile(join(root, 'config.toml'), source);
  const read = (origin = HTTPS_TEST_ORIGIN) =>
    seller.loadSellerTls(environment, origin);
  const doctor = () =>
    sellerDoctor({
      environment,
      cwd: root,
      probes: {
        fetch: async () => new Response(null, { status: 503 }),
        tokenizer: async () => undefined,
      },
    });
  return { root, role, environment, cert, key, credentials, read, doctor };
}

const invalid = (error: unknown) =>
  error instanceof NodeError &&
  error.code === NODE_ERROR_CODES.SELLER_TLS_INVALID &&
  error.message === error.code &&
  error.cause === undefined &&
  !JSON.stringify(error).includes(FAKE_SECRET);

void test('seller TLS reads a matching key and certificate from the private seller role only', async (t) => {
  const { credentials, read, environment } = await fixture(t);
  assert.equal(ROLE_FILES.tlsCert, 'tls-cert.pem');
  assert.equal(ROLE_FILES.tlsKey, 'tls-key.pem');
  for (const loaded of [
    await read(),
    await seller.loadSellerTls(environment),
  ]) {
    assert.ok(loaded.cert.equals(credentials.cert));
    assert.ok(loaded.key.equals(credentials.key));
  }
  await assert.rejects(read('https://different.example.com'), invalid);
});

void test('seller TLS rejects missing, mismatched, oversized and malformed material without disclosing any of it', async (t) => {
  const { root, credentials, read, cert, key } = await fixture(t);
  const other = await peerCredentials(root);
  await writeFile(key, other.key);
  await assert.rejects(read(), invalid);
  await writeFile(
    key,
    Buffer.concat([credentials.key, Buffer.alloc(32 * 1024, 32)]),
  );
  await assert.rejects(read(), invalid);
  await writeFile(key, credentials.key);
  await writeFile(
    cert,
    Buffer.concat([credentials.cert, Buffer.alloc(256 * 1024, 32)]),
  );
  await assert.rejects(read(), invalid);
  await writeFile(cert, FAKE_SECRET);
  await assert.rejects(read(), invalid);
  await rm(cert);
  await assert.rejects(read(), invalid);
});

void test('seller TLS rejects an expired or not yet valid leaf certificate', async (t) => {
  const { read } = await fixture(t);
  const now = Date.now();
  const day = 86_400_000;
  t.mock.timers.enable({ apis: ['Date'], now: now - day });
  await assert.rejects(read(), invalid);
  t.mock.timers.setTime(now + 2 * day);
  await assert.rejects(read(), invalid);
});

void test('seller TLS rejects hard links and non-regular files', async (t) => {
  const { root, read, key, cert } = await fixture(t);
  const other = join(root, 'alias');
  await link(key, other);
  await assert.rejects(read(), invalid);
  await rm(other);
  await rm(cert);
  await mkdir(cert);
  await assert.rejects(read(), invalid);
});

void test('seller TLS requires owner-only files and a private directory on POSIX', async (t) => {
  if (process.platform === 'win32') return;
  const { root, role, read, cert, key } = await fixture(t);
  for (const path of [cert, key, role]) {
    await chmod(path, path === role ? 0o755 : 0o644);
    await assert.rejects(read(), invalid);
    await chmod(path, path === role ? 0o700 : 0o600);
  }
  await rm(key);
  await symlink(join(root, 'ephemeral-tls.pem'), key);
  await assert.rejects(read(), invalid);
});

void test('doctor checks the relay and TLS independently in both mode', async (t) => {
  const { doctor, key } = await fixture(t, both);
  const good = await doctor();
  assert.equal(
    good.checks.find((item) => item.check === DOCTOR_CHECKS.TLS)?.status,
    DOCTOR_STATUS.OK,
  );
  assert.equal(
    good.checks.find((item) => item.check === DOCTOR_CHECKS.RELAYS)?.code,
    RELAY_CONFIGURATION_CODES.INVALID_TOKEN,
  );
  await writeFile(key, FAKE_SECRET);
  const bad = await doctor();
  assert.equal(
    bad.checks.find((item) => item.check === DOCTOR_CHECKS.TLS)?.code,
    NODE_ERROR_CODES.SELLER_TLS_INVALID,
  );
  assert.equal(
    bad.checks.find((item) => item.check === DOCTOR_CHECKS.RELAYS)?.status,
    DOCTOR_STATUS.FAIL,
  );
  assert.equal(JSON.stringify([good, bad]).includes(FAKE_SECRET), false);
});

void test('doctor checks TLS instead of Iroh and reports only static codes', async (t) => {
  const { doctor, root, key } = await fixture(t);
  const good = await doctor();
  assert.equal(
    good.checks.some((item) => item.check === DOCTOR_CHECKS.RELAYS),
    false,
  );
  assert.deepEqual(
    good.checks.find((item) => item.check === DOCTOR_CHECKS.TLS),
    {
      check: DOCTOR_CHECKS.TLS,
      status: DOCTOR_STATUS.OK,
      code: DOCTOR_CODES.READY,
    },
  );
  await writeFile(key, FAKE_SECRET);
  const bad = await doctor();
  assert.deepEqual(
    bad.checks.find((item) => item.check === DOCTOR_CHECKS.TLS),
    {
      check: DOCTOR_CHECKS.TLS,
      status: DOCTOR_STATUS.FAIL,
      code: NODE_ERROR_CODES.SELLER_TLS_INVALID,
    },
  );
  for (const value of [
    root,
    FAKE_SECRET,
    'BEGIN CERTIFICATE',
    HTTPS_TEST_ORIGIN,
  ])
    assert.equal(JSON.stringify([good, bad]).includes(value), false);
});
