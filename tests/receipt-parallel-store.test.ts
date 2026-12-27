import assert from 'node:assert/strict';
import test from 'node:test';

import { openReceiptStore } from '@gyblos/node/receipts';

import { receiptUploadFixture } from './support/receipt-upload-fixture';

async function openStore() {
  const fixture = await receiptUploadFixture();
  const store = openReceiptStore(fixture.options);
  await store.put(await fixture.next(1));
  const receipts = [];
  for (let index = 2; index <= 17; index++)
    receipts.push(await fixture.next(index));
  return { store, receipts };
}

void test('receipts saved, read and listed at the same time are all kept', async () => {
  const { store, receipts } = await openStore();
  const work = await Promise.allSettled(
    receipts.flatMap((receipt) => [
      store.put(receipt),
      store.listPending(),
      store.uploadHealth(),
    ]),
  );
  assert.deepEqual(
    work.filter(({ status }) => status === 'rejected'),
    [],
  );
  assert.equal((await store.listPending()).length, 17);
});

void test('a receipt cancelled while it waits is not saved and does not stop the next one', async () => {
  const { store, receipts } = await openStore();
  const cut = new AbortController();
  const [first, cancelled, last] = receipts;
  const work = [
    store.put(first!),
    store.put(cancelled!, cut.signal),
    store.put(last!),
  ];
  cut.abort();
  const outcomes = await Promise.allSettled(work);
  assert.deepEqual(
    outcomes.map(({ status }) => status),
    ['fulfilled', 'rejected', 'fulfilled'],
  );
  assert.equal((await store.listPending()).length, 3);
});
