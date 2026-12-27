import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import type { FreeSellerReceiptInput } from '@gyblos/core/receipts';
import {
  createSellerReceiptRuntime,
  type ReceiptRuntimeStore,
} from '@gyblos/node/receipts';
import {
  verifyReceipt,
  type ReceiptV1,
  type SellerReceiptV1,
} from '@gyblos/protocol/receipt';

import { batchDeferred } from './support/batch-deferred';
import { receiptSigner, sellerRecord } from './support/receipt-fixture';

function receiptInput(record: SellerReceiptV1): FreeSellerReceiptInput {
  const { version, pricing, amountAtomic, feeAtomic, ...input } = record;
  assert.ok(version && pricing && amountAtomic && feeAtomic);
  return input;
}

void test('answers that finish together each keep their own receipt', async (t) => {
  const seller = receiptSigner();
  const buyers = [receiptSigner(), receiptSigner(), receiptSigner()];
  const release = batchDeferred<void>();
  const stored: ReceiptV1[] = [];
  const store: ReceiptRuntimeStore = {
    async put(input) {
      await release.promise;
      stored.push(await verifyReceipt(input));
    },
    load: async () => undefined,
    confirm: async () => false,
  };
  const runtime = createSellerReceiptRuntime({
    nodeId: seller.nodeId,
    store,
    signer: seller.sign,
    slots: buyers.length,
  });
  t.after(runtime.close);
  for (const [index, buyer] of buyers.entries())
    runtime.publisher.publish(
      receiptInput({
        ...sellerRecord(seller.nodeId, buyer.nodeId),
        requestId: (index + 1).toString(16).padStart(32, '0'),
      }),
    );
  release.resolve();
  await runtime.settled();
  assert.equal(runtime.health().dropped, 0);
  assert.deepEqual(
    stored.map((receipt) => receipt.seller.record.buyerNodeId).sort(),
    buyers.map((buyer) => buyer.nodeId).sort(),
  );
});

void test('receipts that wait for each other in slow storage are not cut off', async (t) => {
  const seller = receiptSigner();
  const buyers = [receiptSigner(), receiptSigner(), receiptSigner()];
  let last: Promise<unknown> = Promise.resolve();
  const store: ReceiptRuntimeStore = {
    async put(_input, signal) {
      last = last.then(() => delay(250));
      await last;
      signal?.throwIfAborted();
    },
    load: async () => undefined,
    confirm: async () => false,
  };
  const runtime = createSellerReceiptRuntime({
    nodeId: seller.nodeId,
    store,
    signer: seller.sign,
    slots: buyers.length,
  });
  t.after(runtime.close);
  for (const [index, buyer] of buyers.entries())
    runtime.publisher.publish(
      receiptInput({
        ...sellerRecord(seller.nodeId, buyer.nodeId),
        requestId: (index + 1).toString(16).padStart(32, '0'),
      }),
    );
  await runtime.settled();
  const { saved, failed, dropped } = runtime.health();
  assert.deepEqual(
    { saved, failed, dropped },
    { saved: 3, failed: 0, dropped: 0 },
  );
});
