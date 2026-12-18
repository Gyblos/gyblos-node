import assert from 'node:assert/strict';
import test from 'node:test';

import { ExpiredFundedQuoteError } from '@gyblos/node/batch-buyer';
import { BATCH_METHODS } from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { OPENING_STATUS } from '@gyblos/protocol/payment-session';

import { batchPrepareFixture } from './support/batch-prepare';

void test('a quote that expires once the deposit is seen raises the funded expiry and keeps the deposit', async (t) => {
  const f = await batchPrepareFixture(async () => OPENING_STATUS.PRESENT);
  t.after(f.close);
  const quote = await f.offers.quote(1);
  f.intercept(async (...args) => {
    const [request] = args;
    const response = await f.service.exchange(...args);
    if (request.method === BATCH_METHODS.OPEN)
      f.rig.time(quote.offer.expiresAt + 1);
    return response;
  });
  await assert.rejects(
    f.buyer.execute(quote, f.offers.input),
    (error: unknown) =>
      error instanceof ExpiredFundedQuoteError &&
      error.code === PAID_EXECUTION_CODES.EXPIRED,
  );
  assert.deepEqual(f.rig.calls, ['deposit']);
  assert.equal(f.offers.generations(), 0);
});

void test('a new quote after the funded expiry runs on the same channel without a second deposit', async (t) => {
  const f = await batchPrepareFixture(async () => OPENING_STATUS.PRESENT);
  t.after(f.close);
  const first = await f.offers.quote(1);
  f.intercept(async (...args) => {
    const [request] = args;
    const response = await f.service.exchange(...args);
    if (request.method === BATCH_METHODS.OPEN)
      f.rig.time(first.offer.expiresAt + 1);
    return response;
  });
  await assert.rejects(
    f.buyer.execute(first, f.offers.input),
    ExpiredFundedQuoteError,
  );
  f.intercept(undefined);
  const second = await f.offers.quote(2);
  const result = await f.buyer.execute(second, f.offers.input);
  assert.equal(result.text, 'ok!');
  assert.equal(f.session.snapshot().cumulativeAtomic, '40');
  assert.deepEqual(f.rig.calls, ['deposit']);
});
