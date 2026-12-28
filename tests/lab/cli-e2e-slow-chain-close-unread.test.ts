import assert from 'node:assert/strict';
import { test } from 'node:test';

import { atomicToUsdc } from '@gyblos/node/node-config-price';
import { SESSION_REFUND_TEXT } from '@gyblos/protocol/payment-session';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { assertCliE2eMoney, cliE2eMoney } from '../support/cli-e2e-money';
import { paidReply } from '../support/cli-e2e-seller-failures';
import { CLI_E2E_SLOW, cliE2eSlowHost } from '../support/cli-e2e-slow';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const { charge } = CLI_E2E_SLOW;
const SLOT_MS = 400;

void test(
  'a close whose transaction the network does not show is reported as closed by the seller',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const { host, paid, buyer, funded } = await cliE2eSlowHost();
    let slots: NodeJS.Timeout | undefined;
    try {
      await buyer.start();
      const first = await buyer.ask('synthetic question');
      assert.equal(first.execution, 'paid', paidReply(buyer, first));
      await buyer.current().stop();
      host.chain.readAfter(CLI_E2E.caseMs);
      slots = setInterval(() => host.chain.vm.nextSlot(), SLOT_MS);
      const prefix = paid[0]!.role.nodeId.slice(0, 8);
      const args = ['buyer', 'channels', 'close', prefix, '--yes'];
      const closed = await buyer.run(args);
      assert.equal(closed.code, 0, closed.stdout + closed.stderr);
      assert.ok(
        closed.stdout.includes(
          `Closed the channel with seller ${prefix}.\nSpent: ${atomicToUsdc(charge)} USDC\n${SESSION_REFUND_TEXT.NOT_SHOWN}\n`,
        ),
        closed.stdout,
      );
      const money = await cliE2eMoney(host, buyer);
      assertCliE2eMoney(money, { funded, charged: charge, settled: charge });
    } finally {
      clearInterval(slots);
      await host.close();
    }
  },
);
