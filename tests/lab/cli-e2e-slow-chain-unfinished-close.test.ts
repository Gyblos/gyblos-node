import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  answeredOnce,
  closeKilledOnceSettled,
} from '../support/cli-e2e-answered-once';
import { CLI_E2E } from '../support/cli-e2e-constants';
import { assertCliE2eMoney, cliE2eMoney } from '../support/cli-e2e-money';
import { CLI_E2E_SLOW } from '../support/cli-e2e-slow';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const { charge, deposit } = CLI_E2E_SLOW;

void test(
  'withdrawing a channel its seller already settled returns the money, although that settlement is not final yet',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const slow = await answeredOnce();
    const { host, buyer, funded } = slow;
    try {
      await closeKilledOnceSettled(slow);
      const withdrawn = await buyer.run(['buyer', 'withdraw', '--yes']);
      assert.equal(withdrawn.code, 0, withdrawn.stdout + withdrawn.stderr);
      const money = await cliE2eMoney(host, buyer);
      assertCliE2eMoney(money, { funded, charged: charge, settled: charge });
      assert.deepEqual(
        money.rows.map((row) => [row.state, row.returnsAtomic]),
        [['closed', String(deposit - charge)]],
      );
      assert.deepEqual(host.chain.errors(), []);
      assert.deepEqual(host.chain.failures(), []);
    } finally {
      await host.close();
    }
  },
);
