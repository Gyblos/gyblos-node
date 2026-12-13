import assert from 'node:assert/strict';
import test from 'node:test';

import { CREDIT_CODES } from '@gyblos/free-credits/constants';

import { config } from './support/free-credits-fixture';
import {
  BUDGET,
  claimedFixture,
  remaining,
  reportBody,
  reserveBody,
  USE_A,
} from './support/free-credits-usage-helpers';

void test('two reserves of one use racing for the last tokens: one is recorded and the other is refused as already recorded', async () => {
  const { credit, grant } = await claimedFixture({
    config: config({
      grantValueUsdMicros: 20_480,
      tokenPriceUsdMicrosPerMillion: 5_000_000,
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
