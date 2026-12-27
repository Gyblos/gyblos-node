import assert from 'node:assert/strict';
import { test } from 'node:test';

import { UnsentSellerBusyError } from '@gyblos/node/buyer-paid-error';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';

import { multisellerLoopback } from './support/multiseller-session';

void test('a new channel whose preparation does not reach the seller waits its turn, and deposits nothing', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const [offer] = f.offers;
  assert.ok(offer);
  let lost = true;
  const { endpoint } = f.options;
  const buyer = createBuyerSessionPool({
    ...f.options,
    openingSupportsBlocks: false,
    endpoint: {
      ...endpoint,
      connect: async (...args) => {
        if (lost) throw new Error('synthetic lost connection');
        return endpoint.connect(...args);
      },
    },
  });
  t.after(buyer.close);
  const ask = async (sequence: number) =>
    buyer.execute(await offer.quote(sequence), offer.input, t.signal);
  await assert.rejects(ask(1), (error) => {
    assert.ok(error instanceof UnsentSellerBusyError);
    assert.equal(error.waitable, true);
    return true;
  });
  assert.deepEqual(f.a.calls, []);
  assert.deepEqual(await inspectBatchPool(f.paths), []);
  lost = false;
  await ask(2);
  assert.deepEqual(f.a.calls, ['deposit']);
});
