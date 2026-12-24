import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { sellerChoice } from '../support/cli-e2e-cut-answer';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { paidReply } from '../support/cli-e2e-seller-failures';
import { CLI_E2E_SLOW, cliE2eSlow } from '../support/cli-e2e-slow';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const { deposit } = CLI_E2E_SLOW;

void test(
  'two questions at once that each need the deposit of another seller are both answered, with one deposit each',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const { LOW } = CLI_E2E_PRICES;
    const host = await cliE2eHost();
    try {
      const seller = () => host.seller(CLI_E2E_OFFERS.PAID, LOW);
      const [idle, other] = [await seller(), await seller()];
      const waiting = [await seller(), await seller()];
      const sellers = [idle, other, ...waiting];
      const buyer = await host.buyer(sellers, undefined, {
        desktopChosenPrices: true,
        usdcAtomic: deposit * 2n,
      });
      await buyer.start();
      const ask = async ({ role }: typeof idle) => {
        const reply = await buyer.ask(
          'synthetic question',
          sellerChoice({ role }, LOW),
        );
        assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
      };
      await ask(idle);
      await ask(other);
      cliE2eSlow(host);
      const before = host.chain.sent().length;
      await Promise.all(waiting.map(ask));
      const [closes, opens] = [2, 2];
      assert.equal(host.chain.sent().length - before, closes + opens);
      assert.deepEqual(
        sellers.map((asked) => asked.generations()),
        [1, 1, 1, 1],
      );
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
