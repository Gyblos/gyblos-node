import assert from 'node:assert/strict';
import test from 'node:test';

import { CREDIT_CODES } from '@gyblos/free-credits/constants';
import { FREE_CREDIT } from '@gyblos/protocol/constants';
import {
  signFreeCreditClaim,
  verifyFreeCreditGrant,
} from '@gyblos/protocol/free-credit';

import {
  loginClaim as begin,
  buyer,
  config,
  DAY_MS,
  fixture,
  gyblos,
  stranger,
  T0,
  YOUNG_ACCOUNT,
} from './support/free-credits-fixture';

void test('a finished claim for an account older than six months returns a grant bound to the buyer', async () => {
  const credit = fixture();
  const claimToken = await begin(credit);
  const claimed = await credit.post('/v1/claims/complete', { claimToken });
  assert.equal(claimed.status, 200);
  assert.equal(claimed.body.status, 'granted');
  const grant = await verifyFreeCreditGrant(claimed.body.grant, gyblos.address);
  assert.equal(grant.buyer, buyer.address);
  assert.equal(grant.valueUsdMicros, 10_000_000);
  assert.equal(grant.issuedAt, T0);
  assert.equal('expiresAt' in grant, false);
  assert.equal(claimed.body.expiresAt, T0 + 30 * DAY_MS);
  assert.equal(
    credit.dump('credit_grants')[0]?.remaining_usd_micros,
    10_000_000,
  );
});

void test('custom campaign values are stored in exact microdollars', async () => {
  const credit = fixture({
    config: config({ grantValueUsdMicros: 900_719_925_001 }),
  });
  const claimed = await credit.post('/v1/claims/complete', {
    claimToken: await begin(credit),
  });
  const grant = await verifyFreeCreditGrant(claimed.body.grant, gyblos.address);
  assert.equal(grant.valueUsdMicros, 900_719_925_001);
  assert.equal(
    credit.dump('credit_grants')[0]?.remaining_usd_micros,
    grant.valueUsdMicros,
  );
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

void test('an account younger than six months is refused before any claim or campaign slot is used', async () => {
  const credit = fixture();
  const refused = await credit.post('/v1/claims/complete', {
    claimToken: await begin(credit, buyer, 101, YOUNG_ACCOUNT),
  });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.error, CREDIT_CODES.ACCOUNT_TOO_NEW);
  assert.equal(credit.dump('credit_claims').length, 0);
});

void test('six months are counted from the same day of the month, so an account from March 1 is not old enough on August 31', async () => {
  const credit = fixture();
  const login = async () =>
    credit.post('/v1/claims/complete', {
      claimToken: await begin(credit, buyer, 101, '2026-03-01T00:00:00Z'),
    });
  credit.clock.now = Date.parse('2026-08-31T00:00:00Z');
  const tooNew = await login();
  assert.equal(tooNew.status, 403);
  assert.equal(tooNew.body.error, CREDIT_CODES.ACCOUNT_TOO_NEW);
  credit.clock.now = Date.parse('2026-09-01T00:00:00Z');
  const old = await login();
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
});

void test('the campaign cap stops further claims and leaves the count at the cap', async () => {
  const credit = fixture({ config: config({ claimCap: 2 }) });
  const statuses: number[] = [];
  for (const id of [101, 102, 103]) {
    const reply = await credit.post('/v1/claims/complete', {
      claimToken: await begin(credit, buyer, id),
    });
    statuses.push(reply.status);
  }
  assert.deepEqual(statuses, [200, 200, 429]);
  assert.equal(credit.dump('credit_grants').length, 2);
});

void test('a failed grant signature releases the campaign slot and leaves no claim behind', async () => {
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
});

void test('a claim whose row commits before its write fails is delivered once and the account is not burned', async () => {
  const credit = fixture();
  credit.sqlite.failNext({
    kind: 'batch',
    marker: 'insert into "credit_claims"',
  });
  const reply = await credit.post('/v1/claims/complete', {
    claimToken: await begin(credit),
  });
  assert.equal(reply.status, 200);
  assert.equal(reply.body.status, 'granted');
  const grant = await verifyFreeCreditGrant(reply.body.grant, gyblos.address);
  assert.equal(credit.dump('credit_claims')[0]?.grant_id, grant.grantId);
  assert.equal(credit.dump('credit_grants').length, 1);
});

void test('a claim whose row commits and whose read-back also fails answers 503 with no grant, and keeps its slot while the outcome is unknown', async () => {
  const credit = fixture();
  credit.sqlite.failNext({
    kind: 'batch',
    marker: 'insert into "credit_claims"',
  });
  credit.sqlite.failNext({
    kind: 'statement',
    marker: 'select "grant_id" from "credit_claims"',
  });
  const reply = await credit.post('/v1/claims/complete', {
    claimToken: await begin(credit),
  });
  assert.equal(reply.status, 503);
  assert.equal(reply.body.grant, undefined);
  assert.equal(credit.dump('credit_claims').length, 1);
  assert.equal(credit.dump('credit_grants').length, 1);
});

void test('two completes for one account at the same moment grant once and the loser leaves no grant', async () => {
  const credit = fixture();
  const first = await begin(credit);
  const second = await begin(credit, stranger);
  const replies = await Promise.all([
    credit.post('/v1/claims/complete', { claimToken: first }),
    credit.post('/v1/claims/complete', { claimToken: second }),
  ]);
  assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 409]);
  assert.equal(credit.dump('credit_claims').length, 1);
  assert.equal(credit.dump('credit_grants').length, 1);
});

void test('a claim token whose buyer was edited is refused as invalid', async () => {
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

  assert.equal(credit.dump('credit_claims').length, 0);
});

void test('a claim token signed by another key is refused as invalid', async () => {
  const credit = fixture();
  const forged = await signFreeCreditClaim(
    {
      accountId: 101,
      claim: true,
      offerDigest: 'ab'.repeat(32),
      createdAt: 1,
      issuedAt: T0,
      buyer: buyer.address,
    },
    stranger.signer,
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

void test('only the first 100 eligible accounts receive a welcome balance across days and racing claims', async () => {
  const credit = fixture();
  const claim = async (id: number) => {
    return credit.post('/v1/claims/complete', {
      claimToken: await begin(credit, buyer, id),
    });
  };
  for (let id = 1; id <= 99; id++) {
    credit.clock.now += DAY_MS;
    assert.equal((await claim(id)).status, 200);
  }
  credit.sqlite.holdReads('credit_claims', 2);

  const replies = await Promise.all([claim(100), claim(101)]);
  assert.equal(
    replies.find((reply) => reply.status === 429)?.body.error,
    CREDIT_CODES.CAMPAIGN_FULL,
  );
  assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 429]);
  credit.clock.now += DAY_MS;
  assert.equal((await claim(102)).status, 429);
  assert.equal(credit.dump('credit_claims').length, 100);
  assert.equal(credit.dump('credit_grants').length, 100);
});

void test('claims stay disabled without a seller to honor the balance', async () => {
  const credit = fixture({ config: config({ designatedSellers: [] }) });
  const reply = await credit.post('/v1/claims/complete', {
    claimToken: await begin(credit),
  });
  assert.equal(reply.status, 503);
  assert.equal(reply.body.error, CREDIT_CODES.UNAVAILABLE);
});

void test('only fresh login assertions are accepted and a second device flow is unavailable', async () => {
  const credit = fixture();
  assert.equal(
    (await credit.post('/v1/claims/start', { buyer: buyer.address })).status,
    404,
  );
  const claimToken = await begin(credit);
  for (const offset of [-1, FREE_CREDIT.claimLifetimeMs]) {
    credit.clock.now = T0 + offset;
    const reply = await credit.post('/v1/claims/complete', { claimToken });
    assert.equal(reply.body.error, CREDIT_CODES.INVALID_CLAIM);
  }
  assert.equal(credit.dump('credit_claims').length, 0);
});

void test('eligibility uses the login time even if delivery crosses the age cutoff', async () => {
  const credit = fixture();
  credit.clock.now = Date.parse('2026-07-01T00:00:00Z') - 1;
  const claimToken = await begin(credit);
  credit.clock.now++;
  const reply = await credit.post('/v1/claims/complete', { claimToken });
  assert.equal(reply.body.error, CREDIT_CODES.ACCOUNT_TOO_NEW);
  assert.equal(credit.dump('credit_claims').length, 0);
});

void test('service requests without client IP do not share one rate limit across buyers', async () => {
  const keys = new Set<string>();
  const credit = fixture({
    ipLimiter: {
      limit: async ({ key }) => {
        const success = !keys.has(key);
        keys.add(key);
        return { success };
      },
    },
  });
  for (const [id, who] of [
    [1, buyer],
    [2, stranger],
  ] as const) {
    const claimToken = await begin(credit, who, id);
    const response = await credit.app.request(
      'https://credits.internal/v1/claims/complete',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ claimToken }),
      },
    );
    assert.equal(response.status, 200);
  }
  assert.equal(keys.size, 2);
});

void test('passive status takes no place and recovers the same balance after a lost claim response', async () => {
  const credit = fixture();
  const status = async () =>
    credit.post('/v1/claims/complete', {
      claimToken: await begin(credit, buyer, 101, undefined, false),
    });
  assert.equal((await status()).body.status, 'eligible');
  assert.equal(credit.dump('credit_claims').length, 0);
  const original = await credit.post('/v1/claims/complete', {
    claimToken: await begin(credit),
  });
  credit.clock.now += DAY_MS;
  const current = await status();
  assert.equal(current.body.grant, original.body.grant);
  assert.equal(current.body.expiresAt, T0 + 30 * DAY_MS);
  assert.equal(credit.dump('credit_claims').length, 1);
});

void test('account age never moves backwards after a February anniversary', async () => {
  const credit = fixture();
  const check = async (claim: boolean) =>
    credit.post('/v1/claims/complete', {
      claimToken: await begin(
        credit,
        buyer,
        101,
        '2026-02-28T15:00:00Z',
        claim,
      ),
    });
  credit.clock.now = Date.parse('2026-08-28T15:00:00Z');
  const claimed = await check(true);
  assert.equal(claimed.status, 200);
  credit.clock.now = Date.parse('2026-08-29T00:00:00Z');
  assert.equal((await check(false)).body.grant, claimed.body.grant);
});

void test('changing the advertised terms between status and Claim never consumes a place', async () => {
  const terms = config();
  const credit = fixture({ config: terms });
  const status = await credit.post('/v1/claims/complete', {
    claimToken: await begin(credit, buyer, 101, undefined, false),
  });
  assert.equal(status.body.grantTtlDays, 30);
  const claimToken = await begin(credit);
  terms.grantTtlDays = 14;
  const changed = await credit.post('/v1/claims/complete', { claimToken });
  assert.equal(changed.status, 403);
  assert.equal(credit.dump('credit_claims').length, 0);
  assert.equal(credit.dump('credit_grants').length, 0);
});
