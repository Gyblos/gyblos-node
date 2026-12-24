import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test, { type TestContext } from 'node:test';

import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import { CREDIT_CODES } from '@gyblos/free-credits/constants';
import credits from '@gyblos/free-credits/worker';
import {
  parseBuyerSession,
  BUYER_AUTH_ROUTES as PATH,
} from '@gyblos/protocol/buyer-auth';
import { publicAddressFromHex } from '@gyblos/protocol/public-validation';

import { fixture as authFixture, proof } from './support/buyer-auth-worker';
import { createSqliteCreditsD1 } from './support/free-credits-d1';
import {
  buyer,
  CLIENT_IP,
  fixture,
  limiter,
  ORIGIN,
} from './support/free-credits-fixture';

void test('an exhausted IP limit refuses a body of the wrong type before it is parsed', async () => {
  const credit = fixture({ ipLimiter: limiter(false) });
  const reply = await credit.app.request(`${ORIGIN}/v1/claims/complete`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain', 'cf-connecting-ip': CLIENT_IP },
    body: '{}',
  });
  assert.equal(reply.status, 429);
  const body: Record<string, unknown> = JSON.parse(await reply.text());
  assert.equal(body.error, CREDIT_CODES.RATE_LIMITED);
});

void test('an exhausted IP limit refuses an invalid body before its fields are checked', async () => {
  const credit = fixture({ ipLimiter: limiter(false) });
  const reply = await credit.post('/v1/claims/complete', {
    buyer: 'not-an-address',
  });
  assert.equal(reply.status, 429);
  assert.equal(reply.body.error, CREDIT_CODES.RATE_LIMITED);
});

void test('a missing limiter binding fails closed', async () => {
  const credit = fixture({ ipLimiter: null });
  const reply = await credit.post('/v1/claims/complete', {
    buyer: buyer.address,
  });
  assert.equal(reply.status, 503);
  assert.equal(reply.body.error, CREDIT_CODES.UNAVAILABLE);
});

void test('a missing configuration or database makes every route unavailable', async () => {
  for (const credit of [
    fixture({ config: null }),
    fixture({ database: false }),
  ]) {
    const reply = await credit.post('/v1/claims/complete', {
      buyer: buyer.address,
    });
    assert.equal(reply.status, 503);
    assert.equal(reply.body.error, CREDIT_CODES.UNAVAILABLE);
  }
});

void test('plain http requests and non-JSON bodies are refused', async () => {
  const credit = fixture();
  const insecure = await credit.post(
    '/v1/claims/complete',
    { buyer: buyer.address },
    { origin: 'http://credits.gyblos.com' },
  );
  assert.equal(insecure.status, 400);
  assert.equal(insecure.body.error, CREDIT_CODES.HTTPS_REQUIRED);
  const wrongType = await credit.app.request(
    'https://credits.gyblos.com/v1/claims/complete',
    {
      method: 'POST',
      headers: { 'content-type': 'text/plain', 'cf-connecting-ip': CLIENT_IP },
      body: '{}',
    },
  );
  assert.equal(wrongType.status, 415);
});

void test('bodies over the limit are refused before parsing', async () => {
  const credit = fixture();
  const reply = await credit.post('/v1/claims/complete', {
    claimToken: 'x'.repeat(5000),
  });
  assert.equal(reply.status, 413);
  assert.equal(reply.body.error, CREDIT_CODES.BODY_TOO_LARGE);
});

void test('a body stream without a declared length is cut off once it passes the limit', async () => {
  const credit = fixture();
  let pulled = 0;
  const chunk = new TextEncoder().encode(' '.repeat(1024));
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled += 1;
      if (pulled > 10_000) controller.close();
      else controller.enqueue(chunk);
    },
  });
  const init: RequestInit & { duplex: 'half' } = {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'cf-connecting-ip': CLIENT_IP,
    },
    body: stream,
    duplex: 'half',
  };
  const response = await credit.app.fetch(
    new Request(`${ORIGIN}/v1/claims/complete`, init),
  );
  assert.equal(response.status, 413);
  assert.ok(pulled <= 6, `the body was read ${pulled} chunks deep`);
});

void test('an unknown route answers with the JSON error envelope', async () => {
  const credit = fixture();
  const response = await credit.app.request(`${ORIGIN}/v1/unknown`);
  assert.equal(response.status, 404);
  const body: Record<string, unknown> = JSON.parse(await response.text());
  assert.equal(body.error, CREDIT_CODES.NOT_FOUND);
});

void test('a complete body with a buyer or missing fields is refused as an invalid request', async () => {
  const credit = fixture();
  const extra = await credit.post('/v1/claims/complete', {
    claimToken: 'x',
    buyer: buyer.address,
  });
  assert.equal(extra.status, 400);
  assert.equal(extra.body.error, CREDIT_CODES.INVALID_REQUEST);
  const missing = await credit.post('/v1/claims/complete', {});
  assert.equal(missing.status, 400);
});

async function pilot(t: TestContext) {
  const { state, key, bindings, begin, post } = authFixture(
    t,
    Date.UTC(2000, 0, 1),
  );
  state.now = Date.UTC(2026, 11, 1);
  state.id = Number.MAX_SAFE_INTEGER - 1;
  const id = String(state.id);
  const other = String(state.id - 1);
  const db = createSqliteCreditsD1();
  t.after(() => db.raw.close());
  const grant = generateKeyPairSync('ed25519');
  const workerEnv = {
    CREDITS_DB: db,
    CREDITS_IP_LIMITER: bindings.AUTH_IP_LIMITER,
    CREDITS_GRANT_LIMITER: bindings.AUTH_ACCOUNT_LIMITER,
    CREDIT_AUTH_PUBLIC_KEY: publicAddressFromHex(key.publicKey),
    CREDIT_GRANT_PRIVATE_KEY: grant.privateKey
      .export({ format: 'der', type: 'pkcs8' })
      .toString('base64'),
    CREDIT_GRANT_PUBLIC_KEY: publicAddressFromHex(
      Buffer.from(
        grant.publicKey.export({ format: 'jwk' }).x!,
        'base64url',
      ).toString('hex'),
    ),
    CREDIT_DESIGNATED_SELLERS: WELCOME_NODES.map((row) =>
      publicAddressFromHex(row.node),
    ).join(','),
  };
  let access: unknown;
  const env = {
    ...bindings,
    AUTH_CREDITS: {
      fetch: (req: Request) =>
        credits.fetch(
          req,
          access === undefined
            ? workerEnv
            : { ...workerEnv, CREDIT_CLAIM_ACCESS: access },
        ),
    },
  };
  const session = await post(PATH.COMPLETE, await begin(), env);
  t.mock.timers.enable({ apis: ['Date'], now: state.now });
  const { refreshToken } = parseBuyerSession(await session.json());
  const request = (
    route: typeof PATH.CREDIT_STATUS | typeof PATH.CREDIT_CLAIM,
  ) =>
    post(route, { refreshToken, nodeProof: proof(route, refreshToken) }, env);
  const claims = () =>
    db.raw.prepare('select count(*) as n from credit_claims').get()?.n;
  return {
    claims,
    id,
    other,
    request,
    setAccess(value: unknown) {
      access = value;
    },
  };
}

void test('the credit Worker restricts status and Claim to signed pilot accounts until public launch', async (t) => {
  const { claims, id, other, request, setAccess } = await pilot(t);
  assert.equal(claims(), 0);
  for (const invalid of [
    undefined,
    '',
    other,
    '*',
    'PUBLIC',
    id + ',',
    id + ',public',
    id + ',0',
    '0' + id,
    id + ',9007199254740992',
    id + ',1e3',
    id + ', 2',
    id + ',-1',
    id + ',' + id,
    true,
  ]) {
    setAccess(invalid);
    for (const route of [PATH.CREDIT_STATUS, PATH.CREDIT_CLAIM] as const) {
      const denied = await request(route);
      assert.equal(denied.status, 503);
      assert.doesNotMatch(
        await denied.text(),
        new RegExp(id + '|' + other + '|grant|remaining', 'u'),
      );
    }
  }
  assert.equal(claims(), 0);
  setAccess(other + ',' + id);
  assert.deepEqual(await (await request(PATH.CREDIT_STATUS)).json(), {
    status: 'eligible',
    valueUsdMicros: 10000000,
    grantTtlDays: 30,
  });
  assert.equal(claims(), 0);
  assert.equal((await request(PATH.CREDIT_CLAIM)).status, 200);
  assert.equal(claims(), 1);
  setAccess(other);
  assert.equal((await request(PATH.CREDIT_STATUS)).status, 503);
  assert.equal((await request(PATH.CREDIT_CLAIM)).status, 503);
  setAccess('public');
  const restored = await request(PATH.CREDIT_STATUS);
  assert.equal(restored.status, 200);
  const result: unknown = await restored.json();
  assert.ok(result && typeof result === 'object' && 'valueUsdMicros' in result);
  assert.equal(result.valueUsdMicros, 10000000);
  assert.equal(claims(), 1);
});
