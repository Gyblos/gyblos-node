import assert from 'node:assert/strict';
import test from 'node:test';

import { parseCreditConfig } from '@gyblos/free-credits/config';
import { CREDIT_CODES } from '@gyblos/free-credits/constants';
import { FREE_CREDIT } from '@gyblos/protocol/constants';
import {
  creditOfferDigest,
  signFreeCreditClaim,
  verifyFreeCreditGrant,
  WELCOME_OFFER_DIGEST,
  type FreeCreditClaimPayload,
} from '@gyblos/protocol/free-credit';

import {
  buyer,
  config,
  fixture,
  gyblos,
  loginClaim,
  OLD_ACCOUNT,
  ORIGIN,
  otherSeller,
  seller,
  stranger,
  T0,
  YOUNG_ACCOUNT,
} from './support/free-credits-fixture';
import { promotionIssuer } from './support/gateway-promotion-issuer';

const path = FREE_CREDIT.claimPath;
type Pilot = ReturnType<typeof promotionIssuer>;

function token(pilot: Pilot, overrides: Partial<FreeCreditClaimPayload> = {}) {
  return signFreeCreditClaim(
    {
      accountId: 101,
      createdAt: Date.parse(OLD_ACCOUNT),
      issuedAt: pilot.credit.clock.now,
      offerDigest: WELCOME_OFFER_DIGEST,
      buyer: buyer.address,
      claim: true,
      ...overrides,
    },
    pilot.issuer.signer,
  );
}

void test('only a complete, distinct gateway issuer and unique buyer list enable gateway claims', () => {
  const required = {
    CREDIT_AUTH_PUBLIC_KEY: config().authPublicKey,
    CREDIT_GRANT_PUBLIC_KEY: gyblos.address,
  };
  const key = { CREDIT_GATEWAY_PUBLIC_KEY: seller.address };
  const list = { CREDIT_GATEWAY_BUYERS: buyer.address };
  assert.ok(parseCreditConfig(required));
  assert.ok(parseCreditConfig({ ...required, ...key, ...list }));
  for (const invalid of [
    key,
    list,
    ...['', 'bad', required.CREDIT_AUTH_PUBLIC_KEY, gyblos.address].map(
      (value) => ({ ...list, CREDIT_GATEWAY_PUBLIC_KEY: value }),
    ),
    ...[
      '',
      'bad',
      buyer.address + ',',
      [buyer.address, buyer.address].join(','),
    ].map((value) => ({ ...key, CREDIT_GATEWAY_BUYERS: value })),
  ])
    assert.equal(parseCreditConfig({ ...required, ...invalid }), null);
});

void test('the real credit Worker grants a gateway claim and only its bound buyer can recover it', async (t) => {
  const pilot = promotionIssuer(t, [buyer.address, otherSeller.address], T0);
  t.mock.timers.enable({ apis: ['Date'], now: T0 });
  const { credit } = pilot;
  assert.equal(await creditOfferDigest(credit.terms), WELCOME_OFFER_DIGEST);
  const preview = await credit.post(path, {
    claimToken: await token(pilot, { claim: false }),
  });
  assert.equal(preview.body.status, 'eligible');
  assert.equal(credit.dump('credit_claims').length, 0);
  const response = await pilot.fetch(
    new Request(ORIGIN + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ claimToken: await token(pilot) }),
    }),
  );
  assert.equal(response.status, 200);
  const grant = await credit.post(path, {
    claimToken: await token(pilot, { claim: false }),
  });
  assert.equal(grant.body.status, 'granted');
  const payload = await verifyFreeCreditGrant(
    grant.body.grant,
    pilot.grantPublicKey,
  );
  assert.equal(payload.buyer, buyer.address);
  const wrong = await credit.post(path, {
    claimToken: await token(pilot, {
      claim: false,
      buyer: otherSeller.address,
    }),
  });
  assert.equal(wrong.status, 409);
  for (const claim of [true, false]) {
    const reply = await credit.post(path, {
      claimToken: await loginClaim(credit, buyer, 101, OLD_ACCOUNT, claim),
    });
    assert.equal(reply.body.error, CREDIT_CODES.INVALID_CLAIM);
  }
  assert.equal(credit.dump('credit_grants').length, 1);
});

void test('desktop and gateway claims share a single campaign and cannot address each other’s buyers', async (t) => {
  const pilot = promotionIssuer(t, undefined, T0);
  const { credit } = pilot;
  for (const claim of [true, false]) {
    const refused = await credit.post(path, {
      claimToken: await token(pilot, { claim, buyer: stranger.address }),
    });
    assert.equal(refused.body.error, CREDIT_CODES.INVALID_CLAIM);
  }
  const desktop = await credit.post(path, {
    claimToken: await loginClaim(credit, stranger),
  });
  assert.equal(desktop.status, 200);
  for (const claim of [true, false]) {
    const duplicate = await credit.post(path, {
      claimToken: await token(pilot, { claim }),
    });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.error, CREDIT_CODES.ALREADY_CLAIMED);
  }
  const [first, second] = await Promise.all([
    credit.post(path, { claimToken: await token(pilot, { accountId: 102 }) }),
    credit.post(path, { claimToken: await loginClaim(credit, stranger, 102) }),
  ]);
  assert.deepEqual([first.status, second.status].sort(), [200, 409]);
  assert.equal(credit.dump('credit_claims').length, 2);
  assert.equal(credit.dump('credit_grants').length, 2);
});

void test('gateway claims keep the offer, account age, access list, time window and campaign limits', async (t) => {
  const pilot = promotionIssuer(t, undefined, T0);
  const { credit } = pilot;
  for (const invalid of [
    { offerDigest: '0'.repeat(64) },
    { issuedAt: T0 + 1 },
    { issuedAt: T0 - FREE_CREDIT.claimLifetimeMs },
  ]) {
    const reply = await credit.post(path, {
      claimToken: await token(pilot, invalid),
    });
    assert.equal(reply.body.error, CREDIT_CODES.INVALID_CLAIM);
  }
  const young = await credit.post(path, {
    claimToken: await token(pilot, { createdAt: Date.parse(YOUNG_ACCOUNT) }),
  });
  assert.equal(young.body.error, CREDIT_CODES.ACCOUNT_TOO_NEW);
  const limited = fixture({
    config: {
      ...credit.terms,
      allowsClaim: (id) => id !== 101,
      claimCap: 1,
      grantPublicKey: gyblos.address,
    },
  });
  t.after(() => limited.sqlite.raw.close());
  const offerDigest = await creditOfferDigest(limited.terms);
  for (const [accountId, expected] of [
    [101, 503],
    [102, 200],
    [103, 429],
  ] as const) {
    const reply = await limited.post(path, {
      claimToken: await token(pilot, { accountId, offerDigest }),
    });
    assert.equal(reply.status, expected);
  }
  assert.equal(credit.dump('credit_grants').length, 0);
  assert.equal(limited.dump('credit_grants').length, 1);
});

void test('the signed gateway account shares a single service quota across its slots without throttling other accounts', async (t) => {
  const pilot = promotionIssuer(t, [buyer.address, otherSeller.address], T0);
  const seen = new Set<string>();
  const credit = fixture({
    config: { ...pilot.credit.terms, grantPublicKey: gyblos.address },
    ipLimiter: {
      limit: async ({ key }) => {
        const success = !seen.has(key);
        seen.add(key);
        return { success };
      },
    },
  });
  t.after(() => credit.sqlite.raw.close());
  async function submit(claimToken: string) {
    const response = await credit.app.request(ORIGIN + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ claimToken }),
    });
    return response.status;
  }
  assert.equal(
    await submit(await token(pilot, { buyer: stranger.address })),
    403,
  );
  assert.equal(seen.size, 0);
  assert.equal(await submit(await token(pilot, { claim: false })), 200);
  assert.equal(await submit(await token(pilot, { accountId: 102 })), 200);
  assert.equal(
    await submit(await token(pilot, { buyer: otherSeller.address })),
    429,
  );
  assert.equal(await submit(await loginClaim(credit, stranger, 101)), 200);
  assert.equal(await submit(await loginClaim(credit, stranger, 103)), 429);
  assert.ok(seen.has('node:' + stranger.address));
  assert.equal(seen.size, 3);
  for (const [id, status] of [
    [103, 200],
    [104, 429],
  ] as const) {
    const reply = await credit.post(path, {
      claimToken: await token(pilot, { accountId: id }),
    });
    assert.equal(reply.status, status);
  }
  assert.equal(seen.size, 4);
});
