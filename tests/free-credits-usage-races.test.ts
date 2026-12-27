import assert from 'node:assert/strict';
import test from 'node:test';

import { CREDIT_CODES, CREDIT_MODELS } from '@gyblos/free-credits/constants';

import {
  config,
  DAY_MS,
  otherSeller,
  seller,
} from './support/free-credits-fixture';
import {
  BUDGET,
  claimedFixture,
  remaining,
  reportBody,
  reserveBody,
  USE_A,
  USE_B,
} from './support/free-credits-usage-helpers';

void test('two reserves of one use racing for the remaining balance: one is recorded and the other is refused as already recorded', async () => {
  const { credit, grant } = await claimedFixture({
    config: config({
      grantValueUsdMicros: 4096,
    }),
  });
  credit.sqlite.holdReads('credit_reservations', 2);
  const body = await reserveBody(grant);
  const replies = await Promise.all([
    credit.post('/v1/grants/reserve', body),
    credit.post('/v1/grants/reserve', body),
  ]);
  assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 409]);
  const refused = replies.find((reply) => reply.status === 409);
  assert.equal(refused?.body.error, CREDIT_CODES.USE_ALREADY_RECORDED);
  assert.equal(remaining(credit), 0);
  assert.equal(credit.dump('credit_reservations').length, 1);
});

void test('two reports of one use racing: the refund applies once and the other is refused as already reported', async () => {
  const { credit, grant } = await claimedFixture();
  await credit.post('/v1/grants/reserve', await reserveBody(grant));
  credit.sqlite.holdReads('credit_reservations', 2);
  const body = await reportBody(USE_A, 1000);
  const replies = await Promise.all([
    credit.post('/v1/grants/report', body),
    credit.post('/v1/grants/report', body),
  ]);
  assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 409]);
  const refused = replies.find((reply) => reply.status === 409);
  assert.equal(refused?.body.error, CREDIT_CODES.USE_ALREADY_REPORTED);
  assert.equal(remaining(credit), BUDGET - 1000);
});

void test('two designated sellers on different models compete for the same last dollar', async () => {
  const amount = 1_000_000;
  const { credit, grant } = await claimedFixture({
    config: config({
      designatedSellers: [seller.address, otherSeller.address],
      grantValueUsdMicros: amount,
    }),
  });
  const first = await reserveBody(grant, { maxUsdMicros: amount });
  const second = await reserveBody(grant, {
    maxUsdMicros: amount,
    useId: USE_B,
    modelId: CREDIT_MODELS.DEEPSEEK_V4_1_FLASH_1214,
    seller: otherSeller,
    sellerKey: otherSeller,
  });
  credit.sqlite.holdReads('credit_reservations', 2);
  const replies = await Promise.all(
    [first, second].map((body) => credit.post('/v1/grants/reserve', body)),
  );
  assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 402]);
  assert.equal(remaining(credit), 0);
  assert.equal(credit.dump('credit_reservations').length, 1);
});

void test('changing the signed model or price cannot debit the balance', async () => {
  const { credit, grant } = await claimedFixture();
  const body = await reserveBody(grant);
  for (const edit of [
    { modelId: CREDIT_MODELS.DEEPSEEK_V4_1_FLASH_1214 },
    { outputUsdMicrosPerMillion: 1 },
  ]) {
    const reply = await credit.post('/v1/grants/reserve', {
      ...body,
      use: { ...body.use, ...edit },
    });
    assert.equal(reply.status, 403);
  }
  assert.equal(remaining(credit), BUDGET);
});

void test('a designated node cannot reserve another node’s model even with a valid signature', async () => {
  const { credit, grant } = await claimedFixture({
    config: config({
      designatedSellers: [seller.address, otherSeller.address],
      models: [
        CREDIT_MODELS.QWEN3_8_FLASH,
        CREDIT_MODELS.DEEPSEEK_V4_1_FLASH_1214,
      ],
    }),
  });
  const reply = await credit.post(
    '/v1/grants/reserve',
    await reserveBody(grant, { seller: otherSeller, sellerKey: otherSeller }),
  );
  assert.equal(reply.status, 403);
  assert.equal(remaining(credit), BUDGET);
});

void test('a node designated for several models reserves only for those models', async () => {
  const models = [
    CREDIT_MODELS.QWEN3_8_FLASH,
    CREDIT_MODELS.GLM_5_2,
    CREDIT_MODELS.DEEPSEEK_V4_PRO_0813,
  ];
  const { credit, grant } = await claimedFixture({
    config: config({
      designatedSellers: [
        seller.address,
        otherSeller.address,
        otherSeller.address,
      ],
      models,
    }),
  });
  const statuses: number[] = [];
  for (const [index, modelId] of models.entries()) {
    const reply = await credit.post(
      '/v1/grants/reserve',
      await reserveBody(grant, {
        useId: String(index + 1).padStart(32, '0'),
        modelId,
        seller: otherSeller,
        sellerKey: otherSeller,
      }),
    );
    statuses.push(reply.status);
  }
  assert.deepEqual(statuses, [403, 200, 200]);
});

void test('the 30-day claim window closes exactly at expiry without losing an outstanding refund', async () => {
  const { credit, grant } = await claimedFixture();
  credit.clock.now += 30 * DAY_MS - 1;
  assert.equal(
    (await credit.post('/v1/grants/reserve', await reserveBody(grant))).status,
    200,
  );
  credit.clock.now += 1;
  assert.equal(
    (
      await credit.post(
        '/v1/grants/reserve',
        await reserveBody(grant, { useId: USE_B }),
      )
    ).status,
    403,
  );
  assert.equal(
    (await credit.post('/v1/grants/report', await reportBody(USE_A, 100)))
      .status,
    200,
  );
  assert.equal(remaining(credit), BUDGET - 100);
});

void test('a reservation crossing the expiry while waiting for the limiter leaves the balance untouched', async () => {
  const { credit, grant } = await claimedFixture({
    grantLimiter: {
      limit: async () => {
        credit.clock.now++;
        return { success: true };
      },
    },
  });
  credit.clock.now += 30 * DAY_MS - 1;
  const result = await credit.post(
    '/v1/grants/reserve',
    await reserveBody(grant),
  );
  assert.equal(result.status, 403);
  assert.equal(result.body.error, CREDIT_CODES.EXPIRED);
  assert.equal(remaining(credit), BUDGET);
});
