import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { sellerChoice } from '../support/cli-e2e-cut-answer';
import { CLI_E2E_SENDING } from '../support/cli-e2e-landing';
import { paidReply } from '../support/cli-e2e-seller-failures';
import { CLI_E2E_SLOW } from '../support/cli-e2e-slow';
import { slowChain } from '../support/cli-e2e-slow-opening';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

void test(
  'a deposit whose send is refused without a simulation result but lands is used once',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const { host, first, buyer, deposits } = await slowChain();
    try {
      host.chain.sending(CLI_E2E_SENDING.REFUSED_BUT_LANDS);
      await buyer.prepare(sellerChoice(first));
      const reply = await buyer.ask('synthetic question', sellerChoice(first));
      assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
      const refusal = 'Transaction simulation failed';
      const refusals = host.chain.errors();
      assert.ok(refusals.length > 0);
      assert.deepEqual([...new Set(refusals)], [refusal]);
      const [channel, ...others] = await buyer.pool();
      assert.deepEqual(others, []);
      assert.equal(channel?.stored?.snapshot.state, SESSION_STATES.OPEN);
      await new Promise((resolve) => setTimeout(resolve, CLI_E2E_SLOW.landMs));
      assert.equal(deposits(), 1);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
