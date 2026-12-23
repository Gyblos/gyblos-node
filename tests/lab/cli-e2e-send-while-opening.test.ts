import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { sellerChoice, sellerRow } from '../support/cli-e2e-cut-answer';
import { paidReply } from '../support/cli-e2e-seller-failures';
import {
  inspector,
  ONE_USDC,
  slowChain,
  usable,
} from '../support/cli-e2e-slow-opening';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

void test(
  'a question sent while its channel opens waits for that deposit, before and after changing model',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const { host, first, second, buyer, deposits } = await slowChain();
    try {
      const inspect = await inspector(buyer);
      for (const [opened, seller] of [first, second].entries()) {
        await buyer.prepare(sellerChoice(seller));
        await cliE2eUntil(
          async () =>
            (await sellerRow(buyer, seller))?.stored?.openingPending ||
            undefined,
          () => buyer.current().finished()?.stderr,
          'the deposit on its way',
        );
        assert.equal(deposits(), opened);
        const opening = await inspect(seller);
        const reply = await buyer.ask(
          'synthetic question',
          sellerChoice(seller),
        );
        assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
        usable(opening);
        assert.equal(deposits(), opened + 1);
      }
      const pool = await buyer.pool();
      assert.equal(pool.length, 2);
      for (const row of pool) {
        assert.equal(row.stored?.snapshot.state, SESSION_STATES.OPEN);
        assert.equal(row.terms.depositAtomic, ONE_USDC);
        assert.equal(row.uncertain, false);
      }
      const again = await buyer.ask(
        'synthetic question two',
        sellerChoice(first),
      );
      assert.equal(again.execution, 'paid', paidReply(buyer, again));
      assert.equal(deposits(), 2);
      assert.deepEqual(host.chain.errors(), []);
      assert.deepEqual(host.chain.failures(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
