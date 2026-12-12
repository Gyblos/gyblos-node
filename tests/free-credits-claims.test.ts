import assert from 'node:assert/strict';
import test from 'node:test';

import { CREDIT_CODES } from '@gyblos/free-credits/constants';
import { FREE_CREDIT } from '@gyblos/protocol/constants';
import {
  signFreeCreditClaim,
  verifyFreeCreditGrant,
} from '@gyblos/protocol/free-credit';

import {
  buyer,
  CLIENT_IP,
  config,
  DAY_MS,
  fixture,
  githubFake,
  gyblos,
  limiter,
  ORIGIN,
  stranger,
  T0,
  YOUNG_ACCOUNT,
  type CreditsFixture,
  type TestKeys,
} from './support/free-credits-fixture';

async function begin(
  credit: CreditsFixture,
  who: TestKeys = buyer,
): Promise<string> {
  const started = await credit.post('/v1/claims/start', {
    buyer: who.address,
  });
  return String(started.body.claimToken);
}

void test('starting a claim asks GitHub for a device code without scopes and returns a claim token, not the device code', async () => {
  const credit = fixture();
  const reply = await credit.post('/v1/claims/start', {
    buyer: buyer.address,
  });
  assert.equal(reply.status, 200);
  assert.equal(reply.body.userCode, 'ABCD-1234');
  assert.equal(reply.body.verificationUri, 'https://github.com/login/device');
  assert.equal(reply.body.interval, 5);
  assert.equal(reply.body.deviceCode, undefined);
  assert.ok(String(reply.body.claimToken).startsWith('gyblos-claim-v1.'));
  const [call] = credit.github.state.calls;
  assert.equal(call?.url, 'https://github.com/login/device/code');
  const form = new URLSearchParams(call?.body ?? '');
  assert.equal(form.get('client_id'), 'Iv1.synthetic');
  assert.ok(!form.get('scope'));
});

void test('a start without a valid buyer address is refused before GitHub is called', async () => {
  const credit = fixture();
  for (const body of [{}, { buyer: 'not-an-address' }]) {
    const reply = await credit.post('/v1/claims/start', body);
    assert.equal(reply.status, 400);
    assert.equal(reply.body.error, CREDIT_CODES.INVALID_REQUEST);
  }
  assert.equal(credit.github.state.calls.length, 0);
});

void test('a claim still waiting for the user returns pending and stores nothing', async () => {
  const credit = fixture({ github: githubFake({ pendingPolls: 1 }) });
  const claimToken = await begin(credit);
  const pending = await credit.post('/v1/claims/complete', { claimToken });
  assert.equal(pending.status, 200);
  assert.equal(pending.body.status, 'pending');
  assert.equal(credit.dump('credit_claims').length, 0);
});

void test('a finished claim for an account older than six months returns a grant bound to the buyer', async () => {
  const credit = fixture();
  const claimToken = await begin(credit);
  const claimed = await credit.post('/v1/claims/complete', { claimToken });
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

void test('the token budget is exact at extreme values: the division is not rounded through floating point', async () => {
  const credit = fixture({
    config: config({
      grantValueUsdMicros: 900_719_925_001,
      tokenPriceUsdMicrosPerMillion: 900_719_925_001,
    }),
  });
  const claimed = await credit.post('/v1/claims/complete', {
    claimToken: await begin(credit),
  });
  const grant = await verifyFreeCreditGrant(claimed.body.grant, gyblos.address);
  assert.equal(grant.budgetTokens, 1_000_000);
});

void test('the claim row keeps only the numeric GitHub id, the grant and the claim day', async () => {
  const credit = fixture();
  await credit.post('/v1/claims/complete', { claimToken: await begin(credit) });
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
  const refused = await credit.post('/v1/claims/complete', {
    claimToken: await begin(credit),
  });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.error, CREDIT_CODES.ACCOUNT_TOO_NEW);
  assert.equal(credit.dump('credit_claims').length, 0);
  assert.equal(credit.dump('credit_daily_claims').length, 0);
});

void test('six months are counted from the same day of the month, so an account from March 1 is not old enough on August 31', async () => {
  const credit = fixture({
    github: githubFake({ createdAt: '2026-03-01T00:00:00Z' }),
  });
  const claimToken = await begin(credit);
  credit.clock.now = Date.parse('2026-08-31T00:00:00Z');
  const tooNew = await credit.post('/v1/claims/complete', { claimToken });
  assert.equal(tooNew.status, 403);
  assert.equal(tooNew.body.error, CREDIT_CODES.ACCOUNT_TOO_NEW);
  credit.clock.now = Date.parse('2026-09-01T00:00:00Z');
  const old = await credit.post('/v1/claims/complete', { claimToken });
  assert.equal(old.status, 200);
  assert.equal(old.body.status, 'granted');
});

void test('one GitHub account claims once: a second claim is refused and uses no second slot', async () => {
  const credit = fixture();
  const first = await credit.post('/v1/claims/complete', {
    claimToken: await begin(credit),
  });
  assert.equal(first.body.status, 'granted');
  const second = await credit.post('/v1/claims/complete', {
    claimToken: await begin(credit, stranger),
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
    const reply = await credit.post('/v1/claims/complete', {
      claimToken: await begin(credit),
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
    const reply = await credit.post('/v1/claims/complete', {
      claimToken: await begin(credit),
    });
    assert.equal(reply.status, status);
    assert.equal(reply.body.error, code);
    assert.equal(credit.dump('credit_claims').length, 0);
  }
});

void test('an unreachable GitHub fails closed with 503 and consumes no daily slot', async () => {
  const github = githubFake();
  const credit = fixture({ github });
  const claimToken = await begin(credit);
  github.state.unavailable = true;
  const reply = await credit.post('/v1/claims/complete', { claimToken });
  assert.equal(reply.status, 503);
  assert.equal(reply.body.error, CREDIT_CODES.GITHUB_UNAVAILABLE);
  assert.equal(credit.dump('credit_daily_claims').length, 0);
});

void test('a failed grant signature releases the daily slot and leaves no claim behind', async () => {
  const credit = fixture({
    signer: async (bytes) => {
      const domain = new TextDecoder().decode(
        bytes.subarray(0, FREE_CREDIT.messages.grant.length),
      );
      if (domain === FREE_CREDIT.messages.grant)
        throw new Error('signing key unavailable');
      return gyblos.signer(bytes);
    },
  });
  const reply = await credit.post('/v1/claims/complete', {
    claimToken: await begin(credit),
  });
  assert.equal(reply.status, 503);
  assert.equal(reply.body.error, CREDIT_CODES.UNAVAILABLE);
  assert.equal(credit.dump('credit_claims').length, 0);
  assert.equal(credit.dump('credit_daily_claims')[0]?.claims, 0);
});

void test('a claim token whose buyer was edited is refused as invalid and GitHub is not polled', async () => {
  const credit = fixture();
  const token = await begin(credit);
  const [prefix, body, signature] = token.split('.');
  const payload: Record<string, unknown> = JSON.parse(
    Buffer.from(String(body), 'base64').toString('utf8'),
  );
  payload.buyer = stranger.address;
  const edited = [
    prefix,
    Buffer.from(JSON.stringify(payload)).toString('base64'),
    signature,
  ].join('.');
  const reply = await credit.post('/v1/claims/complete', {
    claimToken: edited,
  });
  assert.equal(reply.status, 403);
  assert.equal(reply.body.error, CREDIT_CODES.INVALID_CLAIM);
  assert.equal(credit.github.state.calls.length, 1);
  assert.equal(credit.dump('credit_claims').length, 0);
});

void test('a claim token signed by another key is refused as invalid', async () => {
  const credit = fixture();
  const forged = await signFreeCreditClaim(
    { deviceCode: 'device-synthetic', buyer: buyer.address },
    stranger.signer,
    stranger.address,
  );
  const reply = await credit.post('/v1/claims/complete', {
    claimToken: forged,
  });
  assert.equal(reply.status, 403);
  assert.equal(reply.body.error, CREDIT_CODES.INVALID_CLAIM);
  assert.equal(credit.dump('credit_grants').length, 0);
});

void test('a grant token cannot be presented as a claim token', async () => {
  const credit = fixture();
  const granted = await credit.post('/v1/claims/complete', {
    claimToken: await begin(credit),
  });
  const reply = await credit.post('/v1/claims/complete', {
    claimToken: String(granted.body.grant),
  });
  assert.equal(reply.status, 403);
  assert.equal(reply.body.error, CREDIT_CODES.INVALID_CLAIM);
  assert.equal(credit.dump('credit_claims').length, 1);
});

void test('the IP limiter refuses before GitHub is called', async () => {
  const credit = fixture({ ipLimiter: limiter(false) });
  const reply = await credit.post('/v1/claims/start', {
    buyer: buyer.address,
  });
  assert.equal(reply.status, 429);
  assert.equal(reply.body.error, CREDIT_CODES.RATE_LIMITED);
  assert.equal(credit.github.state.calls.length, 0);
});

void test('a missing limiter binding fails closed', async () => {
  const credit = fixture({ ipLimiter: null });
  const reply = await credit.post('/v1/claims/start', {
    buyer: buyer.address,
  });
  assert.equal(reply.status, 503);
  assert.equal(reply.body.error, CREDIT_CODES.UNAVAILABLE);
  assert.equal(credit.github.state.calls.length, 0);
});

void test('a missing configuration or database makes every route unavailable', async () => {
  for (const credit of [
    fixture({ config: null }),
    fixture({ database: false }),
  ]) {
    const reply = await credit.post('/v1/claims/start', {
      buyer: buyer.address,
    });
    assert.equal(reply.status, 503);
    assert.equal(reply.body.error, CREDIT_CODES.UNAVAILABLE);
  }
});

void test('plain http requests and non-JSON bodies are refused', async () => {
  const credit = fixture();
  const insecure = await credit.post(
    '/v1/claims/start',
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
