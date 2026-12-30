import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  BATCH_METHODS,
  BatchChannelError,
} from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { BLOCK_TEXT, blockProduct } from './support/batch-block-product';
import { batchDeferred } from './support/batch-deferred';
import { within } from './support/test-deadline';

void test('H68 reconciliation keeps unknown holds and verifies each later release independently', async (t) => {
  const f = await blockProduct({ maxInFlight: 3 });
  t.after(f.close);
  const { buyer } = f.f;
  const seller = f.f.seller();
  await f.buyer.execute(await f.offers.quote(1), f.offers.input, t.signal);
  const uncertain = f.f.request(2, '137');
  const released = f.f.request(3, '200');
  const mismatched = f.f.request(4, '150');
  for (const row of [uncertain, released, mismatched])
    await buyer.beginBlocks(row);
  for (const row of [
    released,
    { ...mismatched, requestDigest: f.f.request(5).requestDigest },
  ]) {
    await seller.reserveBlocks(row, f.f.terms.buyerNodeId);
    assert.equal(await seller.releaseUnbilled?.(row.requestId), true);
  }
  await assert.rejects(f.buyer.reconcile(t.signal), {
    code: SESSION_CODES.UNVERIFIED,
  });
  assert.equal(buyer.snapshot().reservedAtomic, '287');
  assert.equal(seller.snapshot().reservedAtomic, '0');
  assert.equal(buyer.snapshot().cumulativeAtomic, '80');
  assert.equal(f.offers.generations(), 1);
  assert.deepEqual(f.f.calls, ['deposit']);
});

void test('H68 recovery retains a released request until the remaining reservation is consistent', async (t) => {
  const f = await blockProduct({ maxInFlight: 2 });
  t.after(f.close);
  const { buyer } = f.f;
  const seller = f.f.seller();
  await f.buyer.execute(await f.offers.quote(1), f.offers.input, t.signal);
  const hold = f.f.request(2, '200');
  await buyer.beginBlocks(hold);
  await seller.reserveBlocks(hold, f.f.terms.buyerNodeId);
  assert.equal(await seller.releaseUnbilled?.(hold.requestId), true);
  const original = seller.snapshot.bind(seller);
  const snapshot = t.mock.method(seller, 'snapshot', () => ({
    ...original(),
    reservedAtomic: '1',
  }));
  await assert.rejects(f.buyer.reconcile(t.signal), {
    code: SESSION_CODES.UNVERIFIED,
  });
  assert.equal(buyer.snapshot().reservedAtomic, '200');
  snapshot.mock.restore();
  await f.buyer.reconcile(t.signal);
  assert.equal(buyer.snapshot().reservedAtomic, '0');
  assert.deepEqual(buyer.snapshot(), seller.snapshot());
  assert.equal(f.offers.generations(), 1);
  assert.deepEqual(f.f.calls, ['deposit']);
});

void test('H68 a cut after a durable unbilled release recovers only the named hold without replay', async (t) => {
  const f = await blockProduct({ maxInFlight: 2 });
  t.after(f.close);
  const { buyer } = f.f;
  const seller = f.f.seller();
  await f.buyer.execute(await f.offers.quote(1), f.offers.input, t.signal);
  const sibling = f.f.request(2, '137');
  await buyer.beginBlocks(sibling);
  await seller.reserveBlocks(sibling, f.f.terms.buyerNodeId);
  const quote = await f.offers.quote(3);
  const generate = t.mock.method(f.offers.live.engine, 'generate', async () => {
    throw new Error('synthetic engine error');
  });
  const { exchange } = f.service;
  t.mock.method(
    f.service,
    'exchange',
    async (...args: Parameters<typeof exchange>) => {
      const [request] = args;
      try {
        return await exchange(...args);
      } finally {
        if (
          request.method === BATCH_METHODS.EXECUTE &&
          request.params.requestId === quote.offer.requestId
        )
          f.wire.reset();
      }
    },
  );
  await assert.rejects(f.buyer.execute(quote, f.offers.input, t.signal));
  assert.equal(generate.mock.callCount(), 1);
  generate.mock.restore();
  assert.equal(seller.snapshot().reservedAtomic, sibling.maxAtomic);
  assert.deepEqual(buyer.snapshot(), seller.snapshot());
  const next = await f.buyer.execute(
    await f.offers.quote(4),
    f.offers.input,
    t.signal,
  );
  assert.equal(next.text, BLOCK_TEXT);
  assert.equal(buyer.snapshot().cumulativeAtomic, '160');
  assert.deepEqual(buyer.snapshot(), seller.snapshot());
  assert.deepEqual(f.f.calls, ['deposit']);
});

void test('H68 a cut EXECUTE cannot send STOP to the first unsigned sibling or replay the question', async (t) => {
  const f = await blockProduct({ maxInFlight: 3 });
  t.after(f.close);
  const { buyer } = f.f;
  const seller = f.f.seller();
  await f.buyer.execute(await f.offers.quote(1), f.offers.input, t.signal);
  const sibling = f.f.request(2, '137');
  await buyer.beginBlocks(sibling);
  await seller.reserveBlocks(sibling, f.f.terms.buyerNodeId);
  const { stop } = f.service;
  assert.ok(stop);
  const stops: string[] = [];
  f.service.stop = (request, peer) => {
    stops.push(request.requestId);
    return stop(request, peer);
  };
  const { exchange } = f.service;
  const quote = await f.offers.quote(3);
  const target = quote.offer.requestId;
  let attempts = 0;
  t.mock.method(
    f.service,
    'exchange',
    async (...args: Parameters<typeof exchange>) => {
      const [request] = args;
      if (
        request.method === BATCH_METHODS.EXECUTE &&
        request.params.requestId === target
      ) {
        attempts++;
        f.wire.reset();
        throw new BatchChannelError(PAID_EXECUTION_CODES.INTERNAL);
      }
      return exchange(...args);
    },
  );
  await assert.rejects(f.buyer.execute(quote, f.offers.input, t.signal));
  assert.equal(attempts, 1);
  assert.deepEqual(stops, [target]);
  assert.equal(buyer.snapshot().reservedAtomic, '337');
  assert.equal(seller.snapshot().reservedAtomic, '137');
  assert.equal(f.offers.generations(), 1);
});

void test('H60 cancellation does not wait indefinitely for durable admission and cleans up its late grant', async (t) => {
  const f = await blockProduct({ maxInFlight: 2 });
  t.after(f.close);
  const stop = new AbortController();
  const admitted = batchDeferred<void>();
  const grantReady = batchDeferred<void>();
  const released = batchDeferred<void>();
  const { buyer } = f.f;
  const { beginBlocks, releaseDeclined } = buyer;
  assert.ok(releaseDeclined);
  t.mock.method(
    buyer,
    'beginBlocks',
    async (...args: Parameters<typeof beginBlocks>) => {
      const grant = await beginBlocks(...args);
      stop.abort();
      admitted.resolve();
      await grantReady.promise;
      return grant;
    },
  );
  buyer.releaseDeclined = async (...args) => {
    await releaseDeclined(...args);
    released.resolve();
  };
  const cancelled = assert.rejects(
    f.buyer.execute(await f.offers.quote(1), f.offers.input, stop.signal),
    {
      code: PAID_EXECUTION_CODES.CANCELLED,
    },
  );
  try {
    await within(Promise.race([admitted.promise, cancelled]));
    await within(cancelled);
  } finally {
    grantReady.resolve();
    await cancelled;
  }
  await within(released.promise);
  assert.equal(buyer.snapshot().reservedAtomic, '0');
  assert.equal(f.offers.generations(), 0);
});

for (const inconsistent of [false, true])
  void test(
    inconsistent
      ? 'H60 seller timeout retains the hold when its sibling disappears from the snapshot'
      : 'H60 seller timeout before any checkpoint releases only the confirmed unsigned request',
    async (t) => {
      const f = await blockProduct({ maxInFlight: 2 });
      t.after(f.close);
      const { buyer } = f.f;
      const seller = f.f.seller();
      await f.buyer.execute(await f.offers.quote(1), f.offers.input, t.signal);
      const sibling = f.f.request(2, '137');
      await buyer.beginBlocks(sibling);
      await seller.reserveBlocks(sibling, f.f.terms.buyerNodeId);
      const snapshot = seller.snapshot.bind(seller);
      const incomplete = inconsistent
        ? t.mock.method(seller, 'snapshot', () => ({
            ...snapshot(),
            reservedAtomic: '0',
          }))
        : undefined;
      const generate = t.mock.method(
        f.offers.live.engine,
        'generate',
        async () => {
          throw new BatchChannelError(PAID_EXECUTION_CODES.TIMEOUT);
        },
      );
      await assert.rejects(
        f.buyer.execute(await f.offers.quote(3), f.offers.input, t.signal),
      );
      assert.equal(generate.mock.callCount(), 1);
      generate.mock.restore();
      incomplete?.mock.restore();
      assert.equal(seller.snapshot().reservedAtomic, '137');
      if (inconsistent) {
        assert.equal(buyer.snapshot().reservedAtomic, '337');
        return;
      }
      assert.deepEqual(buyer.snapshot(), seller.snapshot());
      const next = await f.buyer.execute(
        await f.offers.quote(4),
        f.offers.input,
        t.signal,
      );
      assert.equal(next.text, BLOCK_TEXT);
      assert.equal(buyer.snapshot().cumulativeAtomic, '160');
      assert.deepEqual(buyer.snapshot(), seller.snapshot());
      assert.deepEqual(f.f.calls, ['deposit']);
    },
  );
