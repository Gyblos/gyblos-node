import assert from 'node:assert/strict';
import test from 'node:test';

import { CREDIT_CODES } from '@gyblos/free-credits/constants';

import { DAY_MS } from './support/free-credits-fixture';
import {
  BUDGET,
  claimedFixture,
  remaining,
  reportBody,
  reserveBody,
  USE_A,
  USE_B,
} from './support/free-credits-usage-helpers';

void test('a reserve whose batch fails before it commits leaves neither a reservation nor a debit, so a later report refunds nothing', async () => {
  const { credit, grant } = await claimedFixture();
  credit.sqlite.failNext({
    kind: 'statement',
    marker: 'insert into "credit_reservations"',
  });
  const failed = await credit.post(
    '/v1/grants/reserve',
    await reserveBody(grant),
  );
  assert.equal(failed.status, 503);
  assert.equal(credit.dump('credit_reservations').length, 0);
  await credit.post('/v1/grants/report', await reportBody(USE_A, 0));
  assert.equal(remaining(credit), BUDGET);
});

void test('a report whose state update fails after its refund rolls the whole report back, and a retry refunds once', async () => {
  const { credit, grant } = await claimedFixture();
  await credit.post('/v1/grants/reserve', await reserveBody(grant));
  credit.sqlite.failNext({
    kind: 'statement',
    marker: 'update "credit_reservations"',
  });
  const failed = await credit.post(
    '/v1/grants/report',
    await reportBody(USE_A, 1000),
  );
  assert.equal(failed.status, 503);
  assert.equal(credit.dump('credit_reservations')[0]?.state, 'reserved');
  assert.equal(remaining(credit), BUDGET - 4096);
  const retried = await credit.post(
    '/v1/grants/report',
    await reportBody(USE_A, 1000),
  );
  assert.equal(retried.status, 200);
  assert.equal(remaining(credit), BUDGET - 1000);
});

void test('a reserve whose debit fails after its reservation row is written leaves neither, and a retry debits once', async () => {
  const { credit, grant } = await claimedFixture();
  credit.sqlite.failNext({
    kind: 'statement',
    marker: 'update "credit_grants"',
  });
  const failed = await credit.post(
    '/v1/grants/reserve',
    await reserveBody(grant),
  );
  assert.equal(failed.status, 503);
  assert.equal(credit.dump('credit_reservations').length, 0);
  assert.equal(remaining(credit), BUDGET);
  const retried = await credit.post(
    '/v1/grants/reserve',
    await reserveBody(grant),
  );
  assert.equal(retried.status, 200);
  assert.equal(remaining(credit), BUDGET - 4096);
});

void test('a successful reserve is one D1 call that writes the reservation and the debit, with no read', async () => {
  const { credit, grant } = await claimedFixture();
  const body = await reserveBody(grant);
  credit.sqlite.calls.length = 0;
  const reply = await credit.post('/v1/grants/reserve', body);
  assert.equal(reply.status, 200);
  assert.deepEqual(
    credit.sqlite.calls.map((call) =>
      call.map((query) => query.split(' ', 1)[0]),
    ),
    [['insert', 'update']],
  );
});

void test('a recorded use is refused as already recorded, without a second debit, while the grant is funded, spent out or expired', async () => {
  const { credit, grant } = await claimedFixture();
  const body = await reserveBody(grant);
  await credit.post('/v1/grants/reserve', body);
  async function assertRefused(balance: number): Promise<void> {
    const reply = await credit.post('/v1/grants/reserve', body);
    assert.equal(reply.status, 409);
    assert.equal(reply.body.error, CREDIT_CODES.USE_ALREADY_RECORDED);
    assert.equal(remaining(credit), balance);
  }
  await assertRefused(BUDGET - 4096);
  await credit.post(
    '/v1/grants/reserve',
    await reserveBody(grant, { useId: USE_B, maxUsdMicros: BUDGET - 4096 }),
  );
  await assertRefused(0);
  credit.clock.now += 30 * DAY_MS;
  await assertRefused(0);
  assert.equal(credit.dump('credit_reservations').length, 2);
});

void test('a retry of a reserve whose committed response was lost is refused and debits once', async () => {
  const { credit, grant } = await claimedFixture();
  const body = await reserveBody(grant);
  credit.sqlite.failNext({
    kind: 'batch',
    marker: 'insert into "credit_reservations"',
  });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const reply = await credit.post('/v1/grants/reserve', body);
    assert.equal(reply.status, 409);
    assert.equal(reply.body.error, CREDIT_CODES.USE_ALREADY_RECORDED);
  }
  assert.equal(remaining(credit), BUDGET - 4096);
  assert.equal(credit.dump('credit_reservations').length, 1);
});
