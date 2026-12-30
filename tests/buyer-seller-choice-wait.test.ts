import assert from 'node:assert/strict';
import test from 'node:test';

import { batchDeferred } from './support/batch-deferred';
import { chosenSellerRuntime } from './support/chosen-seller-runtime';

void test('a desktop request for a chosen seller waits behind a routed request on that seller', async (t) => {
  const running = batchDeferred<void>();
  const finish = batchDeferred<void>();
  t.after(() => finish.resolve());
  const order: string[] = [];
  const ask = await chosenSellerRuntime(t, async (name, sending) => {
    sending?.();
    order.push(name);
    if (name === 'routed') {
      running.resolve();
      await finish.promise;
    }
    return name;
  });
  const routed = ask('routed', false);
  await running.promise;
  const chosen = Promise.allSettled([ask('chosen', true)]);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(order, ['routed']);
  finish.resolve();
  assert.equal((await routed).text, 'routed');
  const [outcome] = await chosen;
  assert.equal(outcome?.status, 'fulfilled');
  assert.deepEqual(order, ['routed', 'chosen']);
});
