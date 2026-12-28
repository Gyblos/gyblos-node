import assert from 'node:assert/strict';
import test from 'node:test';

import { CREDIT_CODES, CREDIT_MODELS } from '@gyblos/free-credits/constants';
import { FREE_CREDIT } from '@gyblos/protocol/constants';
import {
  signFreeCreditGrant,
  signFreeCreditMessage,
} from '@gyblos/protocol/free-credit';

import {
  buyer,
  config,
  DAY_MS,
  fixture,
  limiter,
  otherSeller,
  seller,
  stranger,
  type CreditsFixture,
} from './support/free-credits-fixture';
import {
  BUDGET,
  claimedFixture,
  remaining,
  reportBody,
  reserveBody,
  USE_A,
  USE_B,
  USE_C,
} from './support/free-credits-usage-helpers';

void test('a reserve debits the grant and records the use as reserved', async () => {
  const { credit, grant } = await claimedFixture();
  const reply = await credit.post(
    '/v1/grants/reserve',
    await reserveBody(grant),
  );
  assert.equal(reply.status, 200);
  assert.equal(reply.body.reservedUsdMicros, 4096);
  assert.equal(remaining(credit), BUDGET - 4096);
  const [reservation] = credit.dump('credit_reservations');
  assert.equal(reservation?.state, 'reserved');
  assert.equal(reservation?.reserved_usd_micros, 4096);
  assert.equal(reservation?.actual_usd_micros, null);
});

void test('a report refunds the unused part exactly once even after claims close', async () => {
  const { credit, grant } = await claimedFixture();
  await credit.post('/v1/grants/reserve', await reserveBody(grant));
  credit.terms.allowsClaim = () => false;
  const reported = await credit.post(
    '/v1/grants/report',
    await reportBody(USE_A, 1000),
  );
  assert.equal(reported.status, 200);
  assert.equal(reported.body.refundedUsdMicros, 3096);
  assert.equal(remaining(credit), BUDGET - 1000);
  const [reservation] = credit.dump('credit_reservations');
  assert.equal(reservation?.state, 'reported');
  assert.equal(reservation?.actual_usd_micros, 1000);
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
  const first = await reserveBody(grant, {
    useId: USE_A,
    maxUsdMicros: 5_000_000,
  });
  assert.equal((await credit.post('/v1/grants/reserve', first)).status, 200);
  const second = await reserveBody(grant, {
    useId: USE_B,
    maxUsdMicros: 5_000_000,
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
  for (const [useId, maxUsdMicros] of [
    [USE_A, 5_000_000],
    [USE_B, 5_000_000],
  ] as const) {
    assert.equal(
      (
        await credit.post(
          '/v1/grants/reserve',
          await reserveBody(grant, { useId, maxUsdMicros }),
        )
      ).status,
      200,
    );
  }
  const refused = await credit.post(
    '/v1/grants/reserve',
    await reserveBody(grant, { useId: USE_C, maxUsdMicros: 1 }),
  );
  assert.equal(refused.status, 402);
  assert.equal(refused.body.error, CREDIT_CODES.BUDGET_EXHAUSTED);
  assert.equal(remaining(credit), 0);
  assert.equal(credit.dump('credit_reservations').length, 2);
});

void test('an ineligible model cannot reserve any credit', async () => {
  const { credit, grant } = await claimedFixture();
  const reply = await credit.post(
    '/v1/grants/reserve',
    await reserveBody(grant, { modelId: 'qwen3-0.6b' }),
  );
  assert.equal(reply.status, 403);
  assert.equal(reply.body.error, CREDIT_CODES.MODEL_NOT_ELIGIBLE);
  assert.equal(remaining(credit), BUDGET);
});
void test('a grant signed by another key is refused as invalid', async () => {
  const { credit } = await claimedFixture();
  const forged = await signFreeCreditGrant(
    {
      version: FREE_CREDIT.version,
      grantId: '0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f',
      buyer: buyer.address,
      valueUsdMicros: 10_000_000,
      issuedAt: credit.clock.now,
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
    CREATE TRIGGER fail_refund BEFORE UPDATE OF remaining_usd_micros ON credit_grants
    WHEN NEW.remaining_usd_micros > OLD.remaining_usd_micros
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

void test('a report whose refund fails leaves the reservation open, and a retry refunds exactly once', async () => {
  const { credit, grant } = await claimedFixture();
  await credit.post('/v1/grants/reserve', await reserveBody(grant));
  credit.sqlite.raw.exec(`
    CREATE TRIGGER fail_refund BEFORE UPDATE OF remaining_usd_micros ON credit_grants
    WHEN NEW.remaining_usd_micros > OLD.remaining_usd_micros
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

void test('a malformed reserve body is refused as an invalid request', async () => {
  const { credit, grant } = await claimedFixture();
  const body = await reserveBody(grant);
  const reply = await credit.post('/v1/grants/reserve', {
    ...body,
    use: { ...body.use, maxUsdMicros: 0 },
  });
  assert.equal(reply.status, 400);
  assert.equal(reply.body.error, CREDIT_CODES.INVALID_REQUEST);
});

void test('a reserve whose batch commits but whose response is lost is refused as already recorded, and its report refunds once', async () => {
  const { credit, grant } = await claimedFixture();
  credit.sqlite.failNext({
    kind: 'batch',
    marker: 'insert into "credit_reservations"',
  });
  const lost = await credit.post(
    '/v1/grants/reserve',
    await reserveBody(grant),
  );
  assert.equal(lost.status, 409);
  assert.equal(lost.body.error, CREDIT_CODES.USE_ALREADY_RECORDED);
  assert.equal(remaining(credit), BUDGET - 4096);
  const reported = await credit.post(
    '/v1/grants/report',
    await reportBody(USE_A, 0),
  );
  assert.equal(reported.status, 200);
  assert.equal(remaining(credit), BUDGET);
});

void test('welcome credit is one time-limited USD balance across four models at distinct offer prices', async () => {
  const { credit, grant } = await claimedFixture();
  credit.clock.now += 29 * DAY_MS;
  let balance = 10_000_000;
  for (const [index, [modelId, input, output]] of (
    [
      [CREDIT_MODELS.KIMI_K3, 3744000, 18720000],
      [CREDIT_MODELS.QWEN3_8_FLASH, 180000, 570000],
      [CREDIT_MODELS.DEEPSEEK_V4_1_FLASH_1214, 374400, 1508000],
      [CREDIT_MODELS.QWEN4_35B_A3B, 83200, 468000],
    ] as const
  ).entries()) {
    const useId = String(index + 1).padStart(32, '0');
    const request = await reserveBody(grant, {
      useId,
      modelId,
      input,
      output,
      maxUsdMicros: 50000,
    });
    assert.equal(
      (await credit.post('/v1/grants/reserve', request)).status,
      200,
    );
    assert.equal(remaining(credit), balance - 50000);
    const reply = await credit.post(
      '/v1/grants/report',
      await reportBody(useId, 1000, seller, seller.address, 100),
    );
    assert.equal(reply.status, 200);
    balance -= Math.ceil((1000 * input + 100 * output) / 1_000_000);
    assert.equal(remaining(credit), balance);
  }
});

void test('welcome totals distinguish open reservations and actual spend without duplicating the grant', async (t) => {
  const { credit, grant } = await claimedFixture();
  t.after(() => credit.sqlite.raw.close());
  const snapshot = () => ({ ...credit.dump('credit_usage_totals')[0] });
  for (const useId of [USE_A, USE_B]) {
    const body = await reserveBody(grant, { useId });
    const result = await credit.post('/v1/grants/reserve', body);
    assert.equal(result.status, 200);
  }
  assert.deepEqual(snapshot(), {
    budget: BUDGET,
    remaining: BUDGET - 8192,
    reserved: 8192,
    consumed: 0,
  });
  const report = async () =>
    credit.post('/v1/grants/report', await reportBody(USE_A, 1000));
  assert.equal((await report()).status, 200);
  assert.equal((await report()).status, 409);
  assert.deepEqual(snapshot(), {
    budget: BUDGET,
    remaining: BUDGET - 5096,
    reserved: 4096,
    consumed: 1000,
  });
});
