import assert from 'node:assert/strict';
import test from 'node:test';

import { CREDIT_CODES } from '@gyblos/free-credits/constants';
import { verifyFreeCreditGrant } from '@gyblos/protocol/free-credit';

import {
  buyer,
  CLIENT_IP,
  config,
  DAY_MS,
  fixture,
  githubFake,
  gyblos,
  limiter,
  stranger,
  T0,
  YOUNG_ACCOUNT,
} from './support/free-credits-fixture';

void test('starting a claim asks GitHub for a device code without scopes and returns the code to show', async () => {
  const credit = fixture();
  const reply = await credit.post('/v1/claims/start');
  assert.equal(reply.status, 200);
  assert.equal(reply.body.userCode, 'ABCD-1234');
  assert.equal(reply.body.verificationUri, 'https://github.com/login/device');
  assert.equal(reply.body.interval, 5);
  const [call] = credit.github.state.calls;
  assert.equal(call?.url, 'https://github.com/login/device/code');
  const form = new URLSearchParams(call?.body ?? '');
  assert.equal(form.get('client_id'), 'Iv1.synthetic');
  assert.ok(!form.get('scope'));
});

void test('a claim still waiting for the user returns pending and stores nothing', async () => {
  const credit = fixture({ github: githubFake({ pendingPolls: 1 }) });
  const { body } = await credit.post('/v1/claims/start');
  const pending = await credit.post('/v1/claims/complete', {
    deviceCode: body.deviceCode,
    buyer: buyer.address,
  });
  assert.equal(pending.status, 200);
  assert.equal(pending.body.status, 'pending');
  assert.equal(credit.dump('credit_claims').length, 0);
});

void test('a finished claim for an account older than six months returns a grant bound to the buyer', async () => {
  const credit = fixture();
  const { body } = await credit.post('/v1/claims/start');
  const claimed = await credit.post('/v1/claims/complete', {
    deviceCode: body.deviceCode,
    buyer: buyer.address,
  });
  assert.equal(claimed.status, 200);
  assert.equal(claimed.body.status, 'granted');
  const grant = await verifyFreeCreditGrant(claimed.body.grant, gyblos.address);
  assert.equal(grant.buyer, buyer.address);
  assert.equal(grant.valueUsdMicros, 10_000_000);
  assert.equal(grant.priceUsdMicrosPerMillionTokens, 5_000_000);
  assert.equal(grant.budgetTokens, 2_000_000);
  assert.equal(grant.issuedAt, T0);
  assert.equal(grant.expiresAt, T0 + 30 * DAY_MS);
  assert.equal(claimed.body.expiresAt, grant.expiresAt);
});

void test('the claim row keeps only the numeric GitHub id, the grant and the claim day', async () => {
  const credit = fixture();
  const { body } = await credit.post('/v1/claims/start');
  await credit.post('/v1/claims/complete', {
    deviceCode: body.deviceCode,
    buyer: buyer.address,
  });
  const [row] = credit.dump('credit_claims');
  assert.deepEqual(Object.keys(row ?? {}).sort(), [
    'claimed_day',
    'created_at',
    'github_user_id',
    'grant_id',
  ]);
  assert.equal(row?.github_user_id, 101);
  assert.equal(row?.claimed_day, '2027-01-15');
});

void test('an account younger than six months is refused before any claim or daily slot is used', async () => {
  const credit = fixture({ github: githubFake({ createdAt: YOUNG_ACCOUNT }) });
  const { body } = await credit.post('/v1/claims/start');
  const refused = await credit.post('/v1/claims/complete', {
    deviceCode: body.deviceCode,
    buyer: buyer.address,
  });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.error, CREDIT_CODES.ACCOUNT_TOO_NEW);
  assert.equal(credit.dump('credit_claims').length, 0);
  assert.equal(credit.dump('credit_daily_claims').length, 0);
});

void test('one GitHub account claims once: a second claim is refused and uses no second slot', async () => {
  const credit = fixture();
  const { body } = await credit.post('/v1/claims/start');
  const first = await credit.post('/v1/claims/complete', {
    deviceCode: body.deviceCode,
    buyer: buyer.address,
  });
  assert.equal(first.body.status, 'granted');
  const second = await credit.post('/v1/claims/complete', {
    deviceCode: body.deviceCode,
    buyer: stranger.address,
  });
  assert.equal(second.status, 409);
  assert.equal(second.body.error, CREDIT_CODES.ALREADY_CLAIMED);
  assert.equal(credit.dump('credit_claims').length, 1);
  assert.equal(credit.dump('credit_grants').length, 1);
  assert.equal(credit.dump('credit_daily_claims')[0]?.claims, 1);
});

void test('the daily cap stops claims for the rest of the UTC day and leaves the count at the cap', async () => {
  const credit = fixture({ config: config({ dailyClaimCap: 2 }) });
  const statuses: number[] = [];
  for (const id of [101, 102, 103]) {
    credit.github.state.userId = id;
    const { body } = await credit.post('/v1/claims/start');
    const reply = await credit.post('/v1/claims/complete', {
      deviceCode: body.deviceCode,
      buyer: buyer.address,
    });
    statuses.push(reply.status);
  }
  assert.deepEqual(statuses, [200, 200, 429]);
  assert.equal(credit.dump('credit_grants').length, 2);
  assert.equal(credit.dump('credit_daily_claims')[0]?.claims, 2);
});

void test('GitHub denial and an expired device code are refused and store nothing', async () => {
  for (const [outcome, status, code] of [
    ['denied', 403, CREDIT_CODES.ACCESS_DENIED],
    ['expired', 410, CREDIT_CODES.DEVICE_CODE_EXPIRED],
  ] as const) {
    const credit = fixture({ github: githubFake({ outcome }) });
    const { body } = await credit.post('/v1/claims/start');
    const reply = await credit.post('/v1/claims/complete', {
      deviceCode: body.deviceCode,
      buyer: buyer.address,
    });
    assert.equal(reply.status, status);
    assert.equal(reply.body.error, code);
    assert.equal(credit.dump('credit_claims').length, 0);
  }
});

void test('an unreachable GitHub fails closed with 503 and consumes no daily slot', async () => {
  const github = githubFake();
  const credit = fixture({ github });
  const { body } = await credit.post('/v1/claims/start');
  github.state.unavailable = true;
  const reply = await credit.post('/v1/claims/complete', {
    deviceCode: body.deviceCode,
    buyer: buyer.address,
  });
  assert.equal(reply.status, 503);
  assert.equal(reply.body.error, CREDIT_CODES.GITHUB_UNAVAILABLE);
  assert.equal(credit.dump('credit_daily_claims').length, 0);
});

void test('a failed grant signature releases the daily slot and leaves no claim behind', async () => {
  const credit = fixture({
    signer: async () => {
      throw new Error('signing key unavailable');
    },
  });
  const { body } = await credit.post('/v1/claims/start');
  const reply = await credit.post('/v1/claims/complete', {
    deviceCode: body.deviceCode,
    buyer: buyer.address,
  });
  assert.equal(reply.status, 503);
  assert.equal(reply.body.error, CREDIT_CODES.UNAVAILABLE);
  assert.equal(credit.dump('credit_claims').length, 0);
  assert.equal(credit.dump('credit_daily_claims')[0]?.claims, 0);
});

void test('the IP limiter refuses before GitHub is called', async () => {
  const credit = fixture({ ipLimiter: limiter(false) });
  const reply = await credit.post('/v1/claims/start');
  assert.equal(reply.status, 429);
  assert.equal(reply.body.error, CREDIT_CODES.RATE_LIMITED);
  assert.equal(credit.github.state.calls.length, 0);
});

void test('a missing limiter binding fails closed', async () => {
  const credit = fixture({ ipLimiter: null });
  const reply = await credit.post('/v1/claims/start');
  assert.equal(reply.status, 503);
  assert.equal(reply.body.error, CREDIT_CODES.UNAVAILABLE);
  assert.equal(credit.github.state.calls.length, 0);
});

void test('a missing configuration or database makes every route unavailable', async () => {
  for (const credit of [
    fixture({ config: null }),
    fixture({ database: false }),
  ]) {
    const reply = await credit.post('/v1/claims/start');
    assert.equal(reply.status, 503);
    assert.equal(reply.body.error, CREDIT_CODES.UNAVAILABLE);
  }
});

void test('plain http requests and non-JSON bodies are refused', async () => {
  const credit = fixture();
  const insecure = await credit.post('/v1/claims/start', undefined, {
    origin: 'http://credits.gyblos.com',
  });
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
    deviceCode: 'x'.repeat(5000),
    buyer: buyer.address,
  });
  assert.equal(reply.status, 413);
  assert.equal(reply.body.error, CREDIT_CODES.BODY_TOO_LARGE);
});

void test('a complete body with extra or missing fields is refused as an invalid request', async () => {
  const credit = fixture();
  const extra = await credit.post('/v1/claims/complete', {
    deviceCode: 'x',
    buyer: buyer.address,
    login: 'someone',
  });
  assert.equal(extra.status, 400);
  assert.equal(extra.body.error, CREDIT_CODES.INVALID_REQUEST);
  const missing = await credit.post('/v1/claims/complete', { deviceCode: 'x' });
  assert.equal(missing.status, 400);
});
