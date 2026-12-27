import assert from 'node:assert/strict';
import { test } from 'node:test';

import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-routing';
import {
  BATCH_METHODS,
  BatchChannelError,
} from '@gyblos/protocol/batch-channel';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchPrepareFixture } from './support/batch-prepare';
import { failure } from './support/ending-price';

async function refusedWhileBusy(
  t: { after(run: () => unknown): void },
  lost: number,
) {
  const f = await batchPrepareFixture();
  t.after(f.close);
  await f.buyer.execute(await f.offers.quote(1), f.offers.input);
  const asked = f.offers.generations();
  let checks = 0;
  f.intercept(async (...args) => {
    if (args[0].method === BATCH_METHODS.EXECUTE)
      throw new BatchChannelError(SESSION_CODES.BUSY);
    if (args[0].method === BATCH_METHODS.SNAPSHOT && checks++ < lost)
      f.dropConnection();
    return f.service.exchange(...args);
  });
  const error = await failure(
    f.buyer.execute(await f.offers.quote(2), f.offers.input),
  );
  return { f, asked, error };
}

for (const lost of [0, 1, 3])
  void test(`a question that a busy seller refused is proven unsent when the connection is lost ${lost} times while the buyer checks`, async (t) => {
    const { f, asked, error } = await refusedWhileBusy(t, lost);
    assert.ok(error instanceof UnsentSellerBusyError);
    assert.equal(classifyPaidError(error)?.neverSent, true);
    assert.equal(f.rig.buyer.snapshot().reservedAtomic, '0');
    assert.equal(f.offers.generations(), asked);
  });

void test('a question that a busy seller refused stays unconfirmed when the connection does not come back', async (t) => {
  const { operationMs } = BATCH_SESSION_DEFAULTS;
  t.after(() => Object.assign(BATCH_SESSION_DEFAULTS, { operationMs }));
  Object.assign(BATCH_SESSION_DEFAULTS, { operationMs: 1_000 });
  const { f, asked, error } = await refusedWhileBusy(t, Infinity);
  assert.equal(error instanceof UnsentSellerBusyError, false);
  assert.equal(classifyPaidError(error)?.neverSent, false);
  assert.notEqual(f.rig.buyer.snapshot().reservedAtomic, '0');
  assert.equal(f.offers.generations(), asked);
});
