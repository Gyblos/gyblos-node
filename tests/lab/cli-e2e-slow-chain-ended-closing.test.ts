import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  answeredOnce,
  closeKilledOnceSettled,
} from '../support/cli-e2e-answered-once';
import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eMoney } from '../support/cli-e2e-money';
import { paidReply } from '../support/cli-e2e-seller-failures';
import { CLI_E2E_SLOW } from '../support/cli-e2e-slow';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const { charge } = CLI_E2E_SLOW;

void test(
  'a buyer that ended while its channel was closing answers the next question of the same seller on a new channel',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const slow = await answeredOnce();
    const { host, buyer, funded, deposits } = slow;
    try {
      await closeKilledOnceSettled(slow);
      const sends = deposits();
      await buyer.start();
      const next = await buyer.ask('synthetic question after the close');
      assert.equal(next.execution, 'paid', paidReply(buyer, next));
      assert.equal(deposits(), sends + 1);
      const money = await cliE2eMoney(host, buyer);
      assert.equal(money.rows.length, 1);
      assert.equal(money.rows[0]?.state, 'open');
      assert.equal(money.wallet + money.held + charge, funded);
      assert.deepEqual(host.chain.errors(), []);
      assert.deepEqual(host.chain.failures(), []);
    } finally {
      await host.close();
    }
  },
);
