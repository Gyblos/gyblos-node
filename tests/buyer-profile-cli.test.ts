import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ROLE_FILES, rolePathIn } from '@gyblos/config/home';
import { BUYER_AUTH_STATUS } from '@gyblos/protocol/buyer-auth';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { buyer, document } from './support/buyer-cli-json';
import { home, role } from './support/buyer-init';

void test('buyer session commands support offline help and refuse unexpected arguments', async (t) => {
  const h = await home();
  t.after(() => rm(h.directory, { recursive: true, force: true }));
  for (const command of ['login', 'whoami', 'logout']) {
    const help = buyer(h.environment, [command, '--help']);
    assert.equal(help.status, 0, help.stderr);
    assert.ok(help.stdout.includes('gyblos buyer ' + command));
    const error = buyer(h.environment, [command, 'unknown', '--json']);
    assert.equal(error.status, 1);
    assert.equal(document(error.stdout).code, 'CLI_USAGE');
  }
});

void test('buyer login does not start an unattended claim', async (t) => {
  const h = await home();
  t.after(() => rm(h.directory, { recursive: true, force: true }));
  const result = buyer(h.environment, ['login', '--json']);
  assert.equal(result.status, 1);
  assert.equal(document(result.stdout).code, 'CLI_USAGE');
});

void test('the buyer release origin matches the dedicated auth Worker domain', async () => {
  const { BUYER_AUTH_ORIGIN } = await import('@gyblos/config/buyer-auth');
  const { readFile } = await import('node:fs/promises');
  const file = await readFile(
    new URL('../apps/buyer-auth/wrangler.jsonc', import.meta.url),
    'utf8',
  );
  const domain = new URL(BUYER_AUTH_ORIGIN);
  assert.equal(domain.protocol, 'https:');
  assert.ok(file.includes('"pattern": "' + domain.hostname + '"'));
  assert.ok(file.includes('"custom_domain": true'));
});

void test('buyer and seller require the deployed issuer for free and paid inference', async () => {
  const config = await import('@gyblos/config/buyer-auth');
  const { parseBuyerAuthKey } = await import('@gyblos/protocol/buyer-auth');
  const { readFileSync } = await import('node:fs');
  const { default: ts } = await import('typescript');
  const file = new URL('../apps/buyer-auth/wrangler.jsonc', import.meta.url);
  const { config: worker, error } = ts.parseConfigFileTextToJson(
    file.pathname,
    readFileSync(file, 'utf8'),
  );
  assert.equal(error, undefined);
  assert.equal(config.BUYER_AUTH_REQUIRED, true);
  assert.equal(config.SELLER_REQUIRES_BUYER_AUTH, true);
  assert.deepEqual(config.BUYER_AUTH_KEYS, config.BUYER_LOGIN_KEYS);
  assert.ok(config.BUYER_LOGIN_KEYS?.length, 'Missing trusted login keys');
  const keys = config.BUYER_LOGIN_KEYS.map(parseBuyerAuthKey);
  const vars = Reflect.get(worker, 'vars');
  assert.ok(keys.some((key) => key.kid === Reflect.get(vars, 'AUTH_KEY_ID')));
  assert.equal(Reflect.get(worker, 'keep_vars'), true);
  assert.equal(Reflect.has(vars, 'AUTH_GITHUB_CLIENT_ID'), false);
  assert.equal(Reflect.has(vars, 'AUTH_SIGNING_KEY'), false);
  const databases = Reflect.get(worker, 'd1_databases');
  assert.equal(databases.length, 1);
  assert.equal(databases[0].binding, 'AUTH_DB');
  assert.equal(databases[0].database_name, 'gyblos-buyer-auth');
});

async function initializedHome(t: TestContext) {
  const h = await home();
  t.after(() => rm(h.directory, { recursive: true, force: true }));
  const file = rolePathIn(
    h.environment,
    P2P_ROLES.BUYER,
    ROLE_FILES.roleConfig,
  );
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify(role()), { mode: 0o600 });
  return h;
}

async function interactiveLoginWith(
  t: TestContext,
  reply: string,
  expiresIn = 60,
) {
  const h = await initializedHome(t);
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const secret = Buffer.from(
    privateKey.export({ format: 'jwk' }).d!,
    'base64url',
  );
  const nodeId = Buffer.from(
    publicKey.export({ format: 'jwk' }).x!,
    'base64url',
  ).toString('hex');
  const file = (name: string) =>
    rolePathIn(h.environment, P2P_ROLES.BUYER, name);
  await writeFile(file(ROLE_FILES.nodeKey), JSON.stringify([...secret]), {
    mode: 0o600,
  });
  await writeFile(
    file(ROLE_FILES.roleConfig),
    JSON.stringify({ ...role(), nodeId }),
    { mode: 0o600 },
  );
  const child = fileURLToPath(
    new URL('./support/buyer-login-child.ts', import.meta.url),
  );
  const result = spawnSync(process.execPath, ['--import', 'tsx', child], {
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      HOME: h.directory,
      USERPROFILE: h.directory,
      ...h.environment,
      BUYER_LOGIN_REPLY: reply,
      BUYER_LOGIN_EXPIRES_IN: String(expiresIn),
    },
    encoding: 'utf8',
  });
  return result;
}

void test('interactive buyer login displays the device challenge and handles denial without Desktop', async (t) => {
  const result = await interactiveLoginWith(t, 'DENIED');
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stderr,
    /Open https:\/\/github\.com\/login\/device and enter DEMO-TEST/,
  );
  assert.match(result.stderr, /Sign-in was denied on GitHub\./);
  assert.doesNotMatch(result.stderr, /Could not verify the session/);
  assert.equal(result.stdout, '');
  assert.ok(!result.stderr.includes('ab'.repeat(32)));
});

void test('interactive buyer login tells the user to start again when the device code expired', async (t) => {
  const result = await interactiveLoginWith(t, 'EXPIRED');
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stderr,
    /The code expired before it was approved\. Run gyblos buyer login again\./,
  );
  assert.doesNotMatch(result.stderr, /Could not verify the session/);
  assert.equal(result.stdout, '');
});

void test('interactive buyer login says the code expired when no one approves it before the deadline', async (t) => {
  const result = await interactiveLoginWith(t, BUYER_AUTH_STATUS.PENDING, 2);
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stderr,
    /The code expired before it was approved\. Run gyblos buyer login again\./,
  );
  assert.doesNotMatch(result.stderr, /Could not verify the session/);
  assert.equal(result.stdout, '');
});

void test('interactive buyer login keeps the generic message when the session cannot be verified', async (t) => {
  const result = await interactiveLoginWith(t, 'UNAUTHORIZED');
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stderr,
    /Could not verify the session\. Run gyblos buyer login with the account linked to this profile\./,
  );
  assert.equal(result.stdout, '');
});

void test('local logout after a cancelled first login leaves the profile unlinked', async (t) => {
  const h = await initializedHome(t);
  const { buyerProfile } = await import('@gyblos/buyer/profile-session');
  const { BUYER_LOGIN_KEYS } = await import('@gyblos/config/buyer-auth');
  const profile = buyerProfile(h.environment, role().nodeId, BUYER_LOGIN_KEYS);
  const { buyerSignOut } = await import('@gyblos/buyer/profile-login');
  const request = t.mock.fn(async () => ({ revoked: true }));
  await buyerSignOut(profile, false, request);
  await assert.rejects(buyerSignOut(profile, true, request));
  assert.equal(request.mock.callCount(), 0);
  assert.equal(await profile.read(), undefined);
});

void test('unsigned CLI buyers cannot start free or paid inference', async (t) => {
  const h = await initializedHome(t);
  for (const command of ['free', 'start', 'chat']) {
    const result = buyer(h.environment, [command]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /gyblos buyer login/);
  }
});

void test('valid buyer admission, dispatch and seller checks make no issuer requests', async (t) => {
  const h = await initializedHome(t);
  const { acceptanceIssuer } =
    await import('@gyblos/lab-harness/acceptance/buyer-session');
  const { buyerProfile } = await import('@gyblos/buyer/profile-session');
  const { sessionAccess } = await import('@gyblos/buyer/session-access');
  const { verifyBuyerAccess } = await import('@gyblos/protocol/buyer-auth');
  const issuer = acceptanceIssuer();
  const now = Date.now();
  await issuer.login(h.environment, now);
  const { keys } = issuer;
  const nodeId = role().nodeId;
  const profile = buyerProfile(h.environment, nodeId, keys, () => now);
  const request = t.mock.fn(async () =>
    assert.fail('unexpected issuer request'),
  );
  const access = sessionAccess(profile, request, () => now);
  t.after(() => access.close());
  const samples: number[] = [];
  const iterations = 200;
  const p95 = 0.95;
  assert.ok(await access.check());
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    assert.ok(await access.check());
    assert.ok(await access.check());
    const proof = access.buyerAccessToken();
    assert.ok(proof);
    assert.ok(await verifyBuyerAccess(proof, nodeId, keys, now));
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  const median = samples[iterations / 2 - 1]!;
  const tail = samples[Math.ceil(iterations * p95) - 1]!;
  t.diagnostic(
    `Local auth checks (ms, n=${iterations}) p50=${median.toFixed(3)} p95=${tail.toFixed(3)}`,
  );
  assert.equal(request.mock.callCount(), 0);
  await profile.suspend();
  assert.equal(await access.check(), false);
  assert.equal(access.buyerAccessToken(), undefined);
});
