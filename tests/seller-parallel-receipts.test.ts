import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createSellerReceiptRuntime,
  type ReceiptRuntimeStore,
} from '@gyblos/node/receipts';
import { verifyReceipt, type ReceiptV1 } from '@gyblos/protocol/receipt';

import { batchDeferred } from './support/batch-deferred';
import { receiptSigner, sellerRecord } from './support/receipt-fixture';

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
  });
  t.after(runtime.close);
  for (const [index, buyer] of buyers.entries())
    runtime.publisher.publish({
      ...sellerRecord(seller.nodeId, buyer.nodeId),
      requestId: (index + 1).toString(16).padStart(32, '0'),
    });
  release.resolve();
  await runtime.settled();
  assert.equal(runtime.health().dropped, 0);
  assert.deepEqual(
    stored.map((receipt) => receipt.seller.record.buyerNodeId).sort(),
    buyers.map((buyer) => buyer.nodeId).sort(),
  );
});
