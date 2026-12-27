import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { sellerChoice } from '../support/cli-e2e-cut-answer';
import { paidReply } from '../support/cli-e2e-seller-failures';
import { slowChain } from '../support/cli-e2e-slow-opening';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

void test(
  'a question sent as soon as a model is picked is answered, before and after changing model',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const { host, first, second, buyer, deposits } = await slowChain();
    try {
      for (const [opened, seller] of [first, second].entries()) {
        await buyer.prepare(sellerChoice(seller));
        const reply = await buyer.ask(
          'synthetic question',
          sellerChoice(seller),
        );
        assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
        assert.equal(deposits(), opened + 1);
      }
      assert.deepEqual(host.chain.errors(), []);
      assert.deepEqual(host.chain.failures(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
