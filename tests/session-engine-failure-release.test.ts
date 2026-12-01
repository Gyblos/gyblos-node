import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DeclinedChannelRequest } from '@gyblos/node/batch-buyer';
import { SELLER_UNBILLED_RELEASE_FAILED } from '@gyblos/node/constants';
import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  blockProduct,
  configureBlockEngine,
} from './support/batch-block-product';

for (const blocks of [true, false])
  void test(`an engine failure before any output releases the request on both sides (blocks: ${blocks})`, async (t) => {
    const f = await blockProduct({ blocks });
    t.after(f.close);
    f.offers.generate(async () => {
      throw new Error('Synthetic engine failure');
    });
    const failure: unknown = await f.buyer
      .execute(await f.offers.quote(1), f.offers.input)
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    assert.ok(failure instanceof DeclinedChannelRequest);
    assert.equal(failure.code, PAID_EXECUTION_CODES.ENGINE);
    assert.equal(failure.nodeId, f.f.terms.sellerNodeId);
    await f.buyer.settled();
    await f.wire.settled();
    assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
    assert.equal(f.f.seller().snapshot().reservedAtomic, '0');
    assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '0');
    configureBlockEngine(f.offers);
    await f.buyer.execute(await f.offers.quote(2), f.offers.input);
    assert.notEqual(f.f.buyer.snapshot().cumulativeAtomic, '0');
    assert.equal(
      f.f.buyer.snapshot().channelId,
      f.f.seller().snapshot().channelId,
    );
  });

void test('a seller that keeps the failed request leaves the buyer to release it when reconciling', async (t) => {
  const f = await blockProduct();
  t.after(f.close);
  const seller = f.f.seller();
  seller.releaseUnbilled = async () => {
    throw new Error('Synthetic older seller');
  };
  const failures: unknown[] = [];
  const exchange = f.service.exchange;
  f.service.exchange = (...args) =>
    exchange(...args).catch((error: unknown) => {
      failures.push(error);
      throw error;
    });
  f.offers.generate(async () => {
    throw new Error('Synthetic engine failure');
  });
  await assert.rejects(
    f.buyer.execute(await f.offers.quote(1), f.offers.input),
    (error: unknown) =>
      error instanceof BatchChannelError &&
      !(error instanceof DeclinedChannelRequest) &&
      error.code === PAID_EXECUTION_CODES.ENGINE,
  );
  await f.buyer.settled();
  await f.wire.settled();
  assert.equal(failures.length, 1);
  assert.equal(
    Object.getOwnPropertyDescriptor(failures[0], SELLER_UNBILLED_RELEASE_FAILED)
      ?.value,
    true,
  );
  const request = f.f.buyer.pendingBlockRequest();
  assert.ok(request);
  assert.equal(f.f.buyer.snapshot().reservedAtomic, request.maxAtomic);
  assert.equal(await f.buyer.reconcile(), undefined);
  assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
  assert.equal(f.f.buyer.pendingBlockRequest(), undefined);
  assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '0');
  configureBlockEngine(f.offers);
  await assert.rejects(
    f.buyer.execute(await f.offers.quote(2), f.offers.input),
    { code: SESSION_CODES.BUSY },
  );
  assert.equal(await f.buyer.reconcile(), undefined);
  assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
  assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '0');
  assert.equal(f.f.seller().snapshot().cumulativeAtomic, '0');
});

void test('an engine failure after a certified block is never released as unbilled', async (t) => {
  const f = await blockProduct();
  t.after(f.close);
  f.offers.generate(async (input) => {
    await input.onText?.('aa ');
    throw new Error('Synthetic engine interruption');
  });
  await assert.rejects(
    f.buyer.execute(await f.offers.quote(1), f.offers.input),
    (error: unknown) => !(error instanceof DeclinedChannelRequest),
  );
  await f.buyer.settled();
  await f.wire.settled();
  assert.equal(await f.buyer.reconcile(), undefined);
  assert.ok(f.f.buyer.pendingBlockRequest());
});
