import assert from 'node:assert/strict';
import test from 'node:test';

import { NATIVE_CAPABILITY } from '../support/native-runtime';
import { buyerClient } from '../support/session-product-client';
import { sessionProductHost } from '../support/session-product-host';

void test(
  'one failed observation before dispatch is repeated and the request is answered on the same channel',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async (t) => {
    const request = globalThis.fetch;
    const host = await sessionProductHost(undefined, '2000000');
    t.after(host.close);
    const { ask } = await buyerClient(host, request);
    assert.equal((await ask(64)).status, 200);
    const original = host.finance.observeChannel;
    let reads = 0;
    host.finance.observeChannel = async (...args) => {
      if (++reads === 2) throw new Error('Synthetic transient observation');
      return original(...args);
    };
    await host.restartBuyer();
    const attempts = host.engine.attempts();
    const deposits = () =>
      host.finance.calls.filter((call) => call === 'deposit').length;
    const answered = await ask(64);
    assert.equal(answered.status, 200, await answered.clone().text());
    assert.ok(reads > 2);
    assert.equal(host.engine.attempts(), attempts + 1);
    assert.equal(deposits(), 1);
  },
);
