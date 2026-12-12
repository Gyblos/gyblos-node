import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BUDGET,
  claimedFixture,
  remaining,
  reportBody,
  reserveBody,
  USE_A,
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
