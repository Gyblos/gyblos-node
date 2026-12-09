import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import {
  executeApiKeySession,
  reserveApiKey,
} from '@gyblos/buyer/api-key-execution';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { PaidUndeliveredError } from '@gyblos/node/buyer-paid-error';

import { blockProduct } from './support/batch-block-product';

type BlockProduct = Awaited<ReturnType<typeof blockProduct>>;

function refuseSealedBlock(
  t: TestContext,
  f: BlockProduct,
  onRefuse?: () => void,
) {
  const seller = f.f.seller();
  const original = seller.acceptBlock.bind(seller);
  t.mock.method(
    seller,
    'acceptBlock',
    async (...args: Parameters<typeof original>) => {
      if (!args[0].terminal) return original(...args);
      onRefuse?.();
      throw new Error('Synthetic refusal of the sealed block');
    },
  );
}

void test('a sealed voucher the seller never acknowledges is reported as paid and undelivered', async (t) => {
  const f = await blockProduct();
  t.after(f.close);
  refuseSealedBlock(t, f);
  const error = await f.buyer
    .execute(await f.offers.quote(1), f.offers.input)
    .then(
      () => assert.fail('the sealed block must not succeed'),
      (failure: unknown) => failure,
    );
  assert.ok(error instanceof PaidUndeliveredError);
  assert.equal(error.nodeId, f.f.terms.sellerNodeId);
  assert.equal(error.approval.approvedAtomic, '80');
  assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '80');
});

void test('a sealed voucher recovered without its reveal reports its seller as undelivered', async (t) => {
  const undelivered: string[] = [];
  const f = await blockProduct({
    onUndelivered: (nodeId) => undelivered.push(nodeId),
  });
  t.after(f.close);
  const original = f.f.seller().acceptBlock.bind(f.f.seller());
  t.mock.method(
    f.f.seller(),
    'acceptBlock',
    async (...args: Parameters<typeof original>) => {
      await original(...args);
      if (args[0].terminal) throw new Error('Synthetic crash before reveal');
    },
  );
  await assert.rejects(
    f.buyer.execute(await f.offers.quote(1), f.offers.input),
  );
  await f.buyer.settled();
  await f.wire.settled();
  undelivered.length = 0;
  assert.equal(await f.buyer.recoverApproval(), true);
  assert.deepEqual(undelivered, [f.f.terms.sellerNodeId]);
  assert.equal(await f.buyer.recoverApproval(), false);
  assert.deepEqual(undelivered, [f.f.terms.sellerNodeId]);
});

void test('a sealed voucher whose request is cancelled before its acknowledgement still reports its seller', async (t) => {
  const undelivered: string[] = [];
  const f = await blockProduct({
    onUndelivered: (nodeId) => undelivered.push(nodeId),
  });
  t.after(f.close);
  const cancel = new AbortController();
  refuseSealedBlock(t, f, () => cancel.abort());
  await assert.rejects(
    f.buyer.execute(await f.offers.quote(1), f.offers.input, cancel.signal),
  );
  await f.buyer.settled();
  await f.wire.settled();
  assert.deepEqual(undelivered, [f.f.terms.sellerNodeId]);
});

void test('a sealed block revealed before its request is cancelled does not report its seller', async (t) => {
  const undelivered: string[] = [];
  const f = await blockProduct({
    onUndelivered: (nodeId) => undelivered.push(nodeId),
  });
  t.after(f.close);
  const cancel = new AbortController();
  const deltas: string[] = [];
  const error = await f.buyer
    .execute(
      await f.offers.quote(1),
      f.offers.input,
      cancel.signal,
      async (text) => {
        deltas.push(text);
        if (text.includes('c')) cancel.abort();
      },
    )
    .then(
      () => assert.fail('the cancelled request must not succeed'),
      (failure: unknown) => failure,
    );
  await f.buyer.settled();
  await f.wire.settled();
  assert.ok(deltas.some((text) => text.includes('cc')));
  assert.equal(error instanceof PaidUndeliveredError, false);
  assert.deepEqual(undelivered, []);
});

void test('a sealed block revealed before the consumer callback fails is charged to the delegated key without reporting its seller', async (t) => {
  const undelivered: string[] = [];
  const f = await blockProduct({
    onUndelivered: (nodeId) => undelivered.push(nodeId),
  });
  t.after(f.close);
  const keys = await createBuyerApiKeys({
    files: { read: async () => undefined, write: async () => {} },
    scope: {
      network: f.f.terms.network,
      mint: f.f.terms.mint,
      payer: f.f.terms.buyer,
    },
  });
  t.after(() => keys.close());
  const key = await keys.create('Synthetic tools', '100000');
  const op = keys.operation(key.id);
  const quote = await f.offers.quote(1);
  await reserveApiKey(op, quote);
  const deltas: string[] = [];
  await assert.rejects(
    executeApiKeySession(op, quote.offer.nodeId, () =>
      f.buyer.execute(quote, f.offers.input, undefined, async (text) => {
        deltas.push(text);
        if (text.includes('c')) throw new Error('Synthetic consumer failure');
      }),
    ),
    (error) => error instanceof PaidUndeliveredError && error.revealed,
  );
  await f.buyer.settled();
  await f.wire.settled();
  assert.ok(deltas.some((text) => text.includes('cc')));
  const snapshot = await keys.snapshot();
  assert.equal(snapshot.keys[0]?.reservedAtomic, '0');
  assert.equal(snapshot.keys[0]?.approvedAtomic, '80');
  assert.equal(snapshot.blocked, false);
  assert.deepEqual(undelivered, []);
});

void test('a sealed block the seller never acknowledges is charged to the delegated key', async (t) => {
  const f = await blockProduct();
  t.after(f.close);
  refuseSealedBlock(t, f);
  const keys = await createBuyerApiKeys({
    files: { read: async () => undefined, write: async () => {} },
    scope: {
      network: f.f.terms.network,
      mint: f.f.terms.mint,
      payer: f.f.terms.buyer,
    },
  });
  t.after(() => keys.close());
  const key = await keys.create('Synthetic tools', '100000');
  const op = keys.operation(key.id);
  const quote = await f.offers.quote(1);
  await reserveApiKey(op, quote);
  await assert.rejects(
    executeApiKeySession(op, quote.offer.nodeId, () =>
      f.buyer.execute(quote, f.offers.input),
    ),
    (error) => error instanceof PaidUndeliveredError,
  );
  const snapshot = await keys.snapshot();
  assert.equal(snapshot.keys[0]?.reservedAtomic, '0');
  assert.equal(snapshot.keys[0]?.approvedAtomic, '80');
  assert.equal(snapshot.blocked, false);
});
