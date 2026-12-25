import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';

import { cliE2eApiKey } from '../support/cli-e2e-ask';
import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eHost } from '../support/cli-e2e-host';
import { cliE2eAnySeller, cliE2eListed } from '../support/cli-e2e-listed';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const KEY_LIMIT = '1000000';
const { NO_CANDIDATES } = SELLER_SELECTION_CODES;

for (const from of ['the list', 'a choice'] as const)
  void test(
    `the only seller, taken from ${from}, answers the first question after it comes back, asked by the owner or by an API key`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
    async () => {
      const host = await cliE2eHost();
      try {
        const seller = await host.seller();
        await cliE2eListed(host, seller);
        const buyer = await host.buyer(
          [seller],
          from === 'the list' ? cliE2eAnySeller(host) : undefined,
        );
        await buyer.start();
        const key = await cliE2eApiKey(buyer, KEY_LIMIT);
        assert.equal((await key.ask('synthetic first question')).status, 200);

        for (const asker of [buyer, key]) {
          await seller.current().stop('SIGKILL');
          const missed = await asker.ask('synthetic question while it is off');
          assert.deepEqual(
            [missed.status, missed.error, missed.neverSent],
            [503, NO_CANDIDATES, true],
          );
          await seller.start();
          const reply = await asker.ask('synthetic question once it is back');
          assert.equal(reply.execution, 'paid', JSON.stringify(reply));
        }
        assert.equal(seller.generations(), 3);
        assert.equal((await buyer.pool()).length, 1);
        assert.deepEqual(host.chain.errors(), []);
      } finally {
        await host.close();
      }
    },
  );
