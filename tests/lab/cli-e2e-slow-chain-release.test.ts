import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { assertCliE2eMoney, cliE2eMoney } from '../support/cli-e2e-money';
import { paidReply } from '../support/cli-e2e-seller-failures';
import { CLI_E2E_SLOW, cliE2eSlowHost } from '../support/cli-e2e-slow';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const { charge, deposit } = CLI_E2E_SLOW;

void test(
  'a wallet with one deposit asks two sellers in turn: each question is answered once and no money is shown twice',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const { host, buyer, funded, paid } = await cliE2eSlowHost(2, deposit);
    const [first, second] = paid;
    assert.ok(first && second);
    try {
      await buyer.start(['--seller', first.role.nodeId]);
      const opened = await buyer.ask('synthetic question');
      assert.equal(opened.execution, 'paid', paidReply(buyer, opened));
      await buyer.current().stop();
      await buyer.start(['--seller', second.role.nodeId]);
      const other = await buyer.ask('synthetic other seller');
      assert.equal(other.execution, 'paid', paidReply(buyer, other));
      const money = await cliE2eMoney(host, buyer);
      assertCliE2eMoney(money, {
        funded,
        charged: charge * 2n,
        settled: charge,
      });
      const released = money.rows.find(
        (row) => row.sellerNodeId === first.role.nodeId,
      );
      assert.deepEqual(
        [released?.state, released?.returnsAtomic],
        ['closed', String(deposit - charge)],
      );
      await buyer.current().stop();
      await buyer.start(['--seller', first.role.nodeId]);
      const again = await buyer.ask('synthetic question after the release');
      assert.equal(again.execution, 'paid', paidReply(buyer, again));
      assert.equal(first.generations(), 2);
      assert.equal(second.generations(), 1);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
