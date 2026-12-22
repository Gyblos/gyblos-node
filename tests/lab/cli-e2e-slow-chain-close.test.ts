import assert from 'node:assert/strict';
import { test } from 'node:test';

import { atomicToUsdc } from '@gyblos/node/node-config-price';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { assertCliE2eMoney, cliE2eMoney } from '../support/cli-e2e-money';
import { paidReply } from '../support/cli-e2e-seller-failures';
import { CLI_E2E_SLOW, cliE2eSlowHost } from '../support/cli-e2e-slow';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const { charge, deposit } = CLI_E2E_SLOW;

void test(
  'closing a channel waits until its settlement is final, and the next question opens a new channel',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const { host, paid, buyer, funded, deposits } = await cliE2eSlowHost();
    try {
      await buyer.start();
      const first = await buyer.ask('synthetic question');
      assert.equal(first.execution, 'paid', paidReply(buyer, first));
      await buyer.current().stop();
      const prefix = paid[0]!.role.nodeId.slice(0, 8);
      const closed = await buyer.run([
        'buyer',
        'channels',
        'close',
        prefix,
        '--yes',
      ]);
      assert.equal(closed.code, 0, closed.stdout + closed.stderr);
      assert.ok(
        closed.stdout.includes(
          `Closed the channel with seller ${prefix}.\nSpent: ${atomicToUsdc(charge)} USDC (paid to the seller)\nReturned to the wallet: ${atomicToUsdc(deposit - charge)} USDC (final on chain)\n`,
        ),
        closed.stdout,
      );
      const money = await cliE2eMoney(host, buyer);
      assertCliE2eMoney(money, { funded, charged: charge, settled: charge });
      assert.deepEqual(
        money.rows.map((row) => [row.state, row.returnsAtomic]),
        [['closed', String(deposit - charge)]],
      );
      const settledSends = deposits();
      await buyer.start();
      const next = await buyer.ask('synthetic question after the close');
      assert.equal(next.execution, 'paid', paidReply(buyer, next));
      assert.equal(deposits(), settledSends + 1);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
