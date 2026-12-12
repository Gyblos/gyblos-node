import assert from 'node:assert/strict';
import test from 'node:test';

import { CREDIT_CODES } from '@gyblos/free-credits/constants';
import {
  parseFreeCreditToken,
  signFreeCreditGrant,
  signFreeCreditMessage,
} from '@gyblos/protocol/free-credit';

import {
  buyer,
  claimGrant,
  config,
  DAY_MS,
  fixture,
  limiter,
  otherSeller,
  seller,
  stranger,
  type CreditsFixture,
} from './support/free-credits-fixture';

const USE_A = '0102030405060708090a0b0c0d0e0f10';
const USE_B = '1112131415161718191a1b1c1d1e1f20';
const USE_C = '2122232425262728292a2b2c2d2e2f30';
const BUDGET = 2_000_000;

function grantIdOf(grant: string): string {
  return parseFreeCreditToken(grant).payload.grantId;
}

async function reserveBody(
  grant: string,
  options: {
    useId?: string;
    tokens?: number;
    seller?: { address: string };
    buyerKey?: typeof buyer;
    sellerKey?: typeof seller;
  } = {},
) {
  const use = {
    grantId: grantIdOf(grant),
    useId: options.useId ?? USE_A,
    seller: (options.seller ?? seller).address,
    tokens: options.tokens ?? 4096,
  };
  return {
    grant,
    use,
    useSignature: await signFreeCreditMessage(
      'use',
      use,
      (options.buyerKey ?? buyer).signer,
    ),
    sellerSignature: await signFreeCreditMessage(
      'reserve',
      use,
      (options.sellerKey ?? seller).signer,
    ),
  };
}

async function reportBody(
  useId: string,
  actualTokens: number,
  sellerKey = seller,
  sellerAddress = seller.address,
) {
  const report = { useId, seller: sellerAddress, actualTokens };
  return {
    ...report,
    sellerSignature: await signFreeCreditMessage(
      'report',
      report,
      sellerKey.signer,
    ),
  };
}

function remaining(credit: CreditsFixture): number {
  return Number(credit.dump('credit_grants')[0]?.remaining_tokens);
}

async function claimedFixture(options: Parameters<typeof fixture>[0] = {}) {
  const credit = fixture(options);
  const grant = await claimGrant(credit, buyer, 101);
  return { credit, grant };
}

void test('a reserve debits the grant and records the use as reserved', async () => {
  const { credit, grant } = await claimedFixture();
  const reply = await credit.post(
    '/v1/grants/reserve',
    await reserveBody(grant),
  );
  assert.equal(reply.status, 200);
  assert.equal(reply.body.reservedTokens, 4096);
  assert.equal(remaining(credit), BUDGET - 4096);
  const [reservation] = credit.dump('credit_reservations');
  assert.equal(reservation?.state, 'reserved');
  assert.equal(reservation?.reserved_tokens, 4096);
  assert.equal(reservation?.actual_tokens, null);
});

void test('a report refunds the unused part of the reservation exactly once', async () => {
  const { credit, grant } = await claimedFixture();
  await credit.post('/v1/grants/reserve', await reserveBody(grant));
  const reported = await credit.post(
    '/v1/grants/report',
    await reportBody(USE_A, 1000),
  );
  assert.equal(reported.status, 200);
  assert.equal(reported.body.refundedTokens, 3096);
  assert.equal(remaining(credit), BUDGET - 1000);
  const [reservation] = credit.dump('credit_reservations');
  assert.equal(reservation?.state, 'reported');
  assert.equal(reservation?.actual_tokens, 1000);
  const again = await credit.post(
    '/v1/grants/report',
    await reportBody(USE_A, 1000),
  );
  assert.equal(again.status, 409);
  assert.equal(again.body.error, CREDIT_CODES.USE_ALREADY_REPORTED);
  assert.equal(remaining(credit), BUDGET - 1000);
});

void test('a reserve signed by a key other than the grant buyer is refused without a debit', async () => {
  const { credit, grant } = await claimedFixture();
  const reply = await credit.post(
    '/v1/grants/reserve',
    await reserveBody(grant, { buyerKey: stranger }),
  );
  assert.equal(reply.status, 403);
  assert.equal(reply.body.error, CREDIT_CODES.BUYER_SIGNATURE_INVALID);
  assert.equal(remaining(credit), BUDGET);
  assert.equal(credit.dump('credit_reservations').length, 0);
});

void test('a seller outside the designated list cannot reserve', async () => {
  const { credit, grant } = await claimedFixture();
  const reply = await credit.post(
    '/v1/grants/reserve',
    await reserveBody(grant, {
      seller: otherSeller,
      sellerKey: otherSeller,
    }),
  );
  assert.equal(reply.status, 403);
  assert.equal(reply.body.error, CREDIT_CODES.SELLER_NOT_DESIGNATED);
  assert.equal(remaining(credit), BUDGET);
});

void test('a reserve whose seller signature is by another key is refused', async () => {
  const { credit, grant } = await claimedFixture();
  const reply = await credit.post(
    '/v1/grants/reserve',
    await reserveBody(grant, { sellerKey: stranger }),
  );
  assert.equal(reply.status, 403);
  assert.equal(reply.body.error, CREDIT_CODES.SELLER_SIGNATURE_INVALID);
  assert.equal(remaining(credit), BUDGET);
});

void test('replaying the same signed reserve is refused and debits only once', async () => {
  const { credit, grant } = await claimedFixture();
  const body = await reserveBody(grant);
  assert.equal((await credit.post('/v1/grants/reserve', body)).status, 200);
  const replay = await credit.post('/v1/grants/reserve', body);
  assert.equal(replay.status, 409);
  assert.equal(replay.body.error, CREDIT_CODES.USE_ALREADY_RECORDED);
  assert.equal(remaining(credit), BUDGET - 4096);
});

void test('a replay of a recorded reserve is refused as already recorded even when the budget is spent', async () => {
  const { credit, grant } = await claimedFixture();
  const first = await reserveBody(grant, { useId: USE_A, tokens: 1_000_000 });
  assert.equal((await credit.post('/v1/grants/reserve', first)).status, 200);
  const second = await reserveBody(grant, {
    useId: USE_B,
    tokens: 1_000_000,
  });
  assert.equal((await credit.post('/v1/grants/reserve', second)).status, 200);
  assert.equal(remaining(credit), 0);
  const replay = await credit.post('/v1/grants/reserve', first);
  assert.equal(replay.status, 409);
  assert.equal(replay.body.error, CREDIT_CODES.USE_ALREADY_RECORDED);
  assert.equal(remaining(credit), 0);
});

void test('a reserve larger than the remaining budget is refused with no reservation row', async () => {
  const { credit, grant } = await claimedFixture();
  for (const [useId, tokens] of [
    [USE_A, 1_000_000],
    [USE_B, 1_000_000],
  ] as const) {
    assert.equal(
      (
        await credit.post(
          '/v1/grants/reserve',
          await reserveBody(grant, { useId, tokens }),
        )
      ).status,
      200,
    );
  }
  const refused = await credit.post(
    '/v1/grants/reserve',
    await reserveBody(grant, { useId: USE_C, tokens: 1 }),
  );
  assert.equal(refused.status, 402);
  assert.equal(refused.body.error, CREDIT_CODES.BUDGET_EXHAUSTED);
  assert.equal(remaining(credit), 0);
  assert.equal(credit.dump('credit_reservations').length, 2);
});

void test('a grant past its expiry cannot be reserved', async () => {
  const { credit, grant } = await claimedFixture();
  credit.clock.now += 30 * DAY_MS;
  const reply = await credit.post(
    '/v1/grants/reserve',
    await reserveBody(grant),
  );
  assert.equal(reply.status, 403);
  assert.equal(reply.body.error, CREDIT_CODES.GRANT_EXPIRED);
  assert.equal(remaining(credit), BUDGET);
});

void test('a grant signed by another key is refused as invalid', async () => {
  const { credit } = await claimedFixture();
  const forged = await signFreeCreditGrant(
    {
      version: 1,
      grantId: '0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f',
      buyer: buyer.address,
      budgetTokens: 9_000_000,
      valueUsdMicros: 10_000_000,
      priceUsdMicrosPerMillionTokens: 1_000_000,
      issuedAt: credit.clock.now,
      expiresAt: credit.clock.now + DAY_MS,
    },
    stranger.signer,
    stranger.address,
  );
  const reply = await credit.post(
    '/v1/grants/reserve',
    await reserveBody(forged),
  );
  assert.equal(reply.status, 403);
  assert.equal(reply.body.error, CREDIT_CODES.INVALID_GRANT);
});

void test('a report by a different designated seller is refused and refunds nothing', async () => {
  const { credit, grant } = await claimedFixture({
    config: config({
      designatedSellers: [seller.address, otherSeller.address],
    }),
  });
  await credit.post('/v1/grants/reserve', await reserveBody(grant));
  const reply = await credit.post(
    '/v1/grants/report',
    await reportBody(USE_A, 100, otherSeller, otherSeller.address),
  );
  assert.equal(reply.status, 403);
  assert.equal(reply.body.error, CREDIT_CODES.SELLER_MISMATCH);
  assert.equal(remaining(credit), BUDGET - 4096);
});

void test('a report above the reservation is refused and leaves the use reserved', async () => {
  const { credit, grant } = await claimedFixture();
  await credit.post('/v1/grants/reserve', await reserveBody(grant));
  const reply = await credit.post(
    '/v1/grants/report',
    await reportBody(USE_A, 4097),
  );
  assert.equal(reply.status, 422);
  assert.equal(reply.body.error, CREDIT_CODES.USAGE_EXCEEDS_RESERVATION);
  assert.equal(credit.dump('credit_reservations')[0]?.state, 'reserved');
});

void test('a report for an unknown use is refused', async () => {
  const { credit } = await claimedFixture();
  const reply = await credit.post(
    '/v1/grants/report',
    await reportBody(USE_C, 1),
  );
  assert.equal(reply.status, 404);
  assert.equal(reply.body.error, CREDIT_CODES.USE_NOT_FOUND);
});

void test('a per-grant rate limit refuses the reserve before any debit', async () => {
  const { credit, grant } = await claimedFixture({
    grantLimiter: limiter(false),
  });
  const reply = await credit.post(
    '/v1/grants/reserve',
    await reserveBody(grant),
  );
  assert.equal(reply.status, 429);
  assert.equal(reply.body.error, CREDIT_CODES.RATE_LIMITED);
  assert.equal(remaining(credit), BUDGET);
});

void test('two concurrent reserves of the same use debit once', async () => {
  const { credit, grant } = await claimedFixture();
  const body = await reserveBody(grant);
  const replies = await Promise.all([
    credit.post('/v1/grants/reserve', body),
    credit.post('/v1/grants/reserve', body),
  ]);
  assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 409]);
  assert.equal(remaining(credit), BUDGET - 4096);
});

void test('a refund that fails in storage leaves the use reserved so a retry refunds it', async () => {
  const { credit, grant } = await claimedFixture();
  await credit.post('/v1/grants/reserve', await reserveBody(grant));
  credit.sqlite.raw.exec(`
    CREATE TRIGGER fail_refund BEFORE UPDATE OF remaining_tokens ON credit_grants
    WHEN NEW.remaining_tokens > OLD.remaining_tokens
    BEGIN SELECT RAISE(ABORT, 'injected refund failure'); END;
  `);
  const failed = await credit.post(
    '/v1/grants/report',
    await reportBody(USE_A, 1000),
  );
  assert.equal(failed.status, 503);
  assert.equal(credit.dump('credit_reservations')[0]?.state, 'reserved');
  assert.equal(remaining(credit), BUDGET - 4096);
  credit.sqlite.raw.exec('DROP TRIGGER fail_refund');
  const retried = await credit.post(
    '/v1/grants/report',
    await reportBody(USE_A, 1000),
  );
  assert.equal(retried.status, 200);
  assert.equal(remaining(credit), BUDGET - 1000);
});

void test('a report whose refund fails and whose rollback also fails leaves nothing applied, and a retry refunds exactly once', async () => {
  const { credit, grant } = await claimedFixture();
  await credit.post('/v1/grants/reserve', await reserveBody(grant));
  credit.sqlite.raw.exec(`
    CREATE TRIGGER fail_refund BEFORE UPDATE OF remaining_tokens ON credit_grants
    WHEN NEW.remaining_tokens > OLD.remaining_tokens
    BEGIN SELECT RAISE(ABORT, 'injected refund failure'); END;
    CREATE TRIGGER fail_rollback BEFORE UPDATE OF state ON credit_reservations
    WHEN NEW.state = 'reserved' AND OLD.state = 'reported'
    BEGIN SELECT RAISE(ABORT, 'injected rollback failure'); END;
  `);
  const failed = await credit.post(
    '/v1/grants/report',
    await reportBody(USE_A, 1000),
  );
  assert.equal(failed.status, 503);
  assert.equal(credit.dump('credit_reservations')[0]?.state, 'reserved');
  assert.equal(remaining(credit), BUDGET - 4096);
  credit.sqlite.raw.exec(`
    DROP TRIGGER fail_refund;
    DROP TRIGGER fail_rollback;
  `);
  const retried = await credit.post(
    '/v1/grants/report',
    await reportBody(USE_A, 1000),
  );
  assert.equal(retried.status, 200);
  assert.equal(remaining(credit), BUDGET - 1000);
});

void test('a malformed reserve body is refused as an invalid request', async () => {
  const { credit, grant } = await claimedFixture();
  const body = await reserveBody(grant);
  const reply = await credit.post('/v1/grants/reserve', {
    ...body,
    use: { ...body.use, tokens: 0 },
  });
  assert.equal(reply.status, 400);
  assert.equal(reply.body.error, CREDIT_CODES.INVALID_REQUEST);
});
