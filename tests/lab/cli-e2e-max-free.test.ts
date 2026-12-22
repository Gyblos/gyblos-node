import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eAnySeller, cliE2eListed } from '../support/cli-e2e-listed';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const SAVED = 'Spending maximum per answer saved: 0.1 USDC.\n';
const STILL_MISSING =
  'To also pay for answers: set the highest prices you accept, in USDC per million tokens (0 accepts only sellers that charge nothing for that part), for example: `gyblos buyer auto 5 10`.\n';

void test(
  'raising buyer max keeps free answers and pays nobody until buyer auto sets the price limits',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const free = await host.seller(CLI_E2E_OFFERS.FREE);
      const paid = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW);
      const buyer = await host.buyer([free], (config: BuyerSelectionConfig) => {
        cliE2eAnySeller(host)(config);
        delete config.discovery!.paidAuto;
        config.request.maxAtomic = '0';
        config.request.priceCeilings = {
          inputAtomicPerMtok: '0',
          outputAtomicPerMtok: '0',
        };
      });
      for (const seller of [free, paid]) await cliE2eListed(host, seller);
      const funded = await buyer.balance();
      const sent = host.chain.sent().length;
      const before = [free.generations(), paid.generations()] as const;
      const answer = async (content: string, ...args: string[]) => {
        await buyer.start(args);
        const reply = await buyer.ask(content);
        assert.equal((await buyer.current().stop()).code, 0);
        return [reply.execution, reply.error, reply.neverSent];
      };

      const max = await buyer.run(['buyer', 'max', '0.10']);
      assert.deepEqual(
        [max.code, max.stdout, max.stderr],
        [0, SAVED + STILL_MISSING, ''],
      );
      const kept = ['free', undefined, undefined];
      assert.deepEqual(await answer('synthetic question'), kept);
      assert.deepEqual(
        await answer('synthetic question', '--seller', free.role.nodeId),
        kept,
      );
      const [execution, , neverSent] = await answer(
        'synthetic question',
        '--seller',
        paid.role.nodeId,
      );
      assert.deepEqual([execution, neverSent], [undefined, true]);
      assert.deepEqual(
        [free.generations(), paid.generations()],
        [before[0] + 2, before[1]],
      );
      assert.deepEqual(await buyer.pool(), []);
      assert.deepEqual(await buyer.balance(), funded);
      assert.equal(host.chain.sent().length, sent);

      const auto = await buyer.run(['buyer', 'auto', '5', '10']);
      assert.equal(auto.code, 0, auto.stderr);
      const again = await buyer.run(['buyer', 'max', '0.10']);
      assert.deepEqual([again.code, again.stdout], [0, SAVED]);
      assert.deepEqual(
        await answer('synthetic question', '--seller', paid.role.nodeId),
        ['paid', undefined, undefined],
      );
      assert.equal((await buyer.run(['buyer', 'auto', 'off'])).code, 0);
      const paidOff = await buyer.run(['buyer', 'max', '0.10']);
      assert.deepEqual(
        [paidOff.code, paidOff.stdout],
        [0, SAVED + STILL_MISSING],
      );
      assert.deepEqual(await answer('synthetic question'), kept);
      const off = await buyer.run(['buyer', 'max', '0']);
      assert.deepEqual(
        [off.code, off.stdout],
        [0, 'Spending maximum per answer saved: 0 USDC.\n'],
      );
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
