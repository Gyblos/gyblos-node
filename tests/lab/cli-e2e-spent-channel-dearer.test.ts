import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  DEARER_DEPOSIT,
  DEARER_MARKETS,
  dearerAsker,
  dearerPerson,
} from '../support/cli-e2e-dearer';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eListed } from '../support/cli-e2e-listed';
import { assertCliE2eMoney, cliE2eMoney } from '../support/cli-e2e-money';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const QUESTIONS = 3;
const SMALL_DEPOSIT = 12_000n;
const LONG = '12345'.repeat(1_000);

for (const market of DEARER_MARKETS)
  void test(
    `gyblos buyer, ${market}: when the open channel of the cheap seller cannot pay for a question and the wallet is empty, the dearer open channel answers`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
    async (t) => {
      const host = await cliE2eHost();
      try {
        const { HIGH, MID } = CLI_E2E_PRICES;
        const dear = await host.seller(CLI_E2E_OFFERS.PAID, HIGH);
        const cheap = await host.seller(CLI_E2E_OFFERS.PAID, MID);
        for (const seller of [dear, cheap]) await cliE2eListed(host, seller);
        const funded = DEARER_DEPOSIT + SMALL_DEPOSIT;
        const buyer = await dearerPerson(host, [dear, cheap], market, funded);
        await buyer.start();
        const { choose } = await dearerAsker(buyer);
        assert.deepEqual(await choose(dear), [200, undefined]);
        const first = await cliE2eMoney(host, buyer);
        assert.deepEqual(await choose(cheap, MID), [200, undefined]);
        const second = await cliE2eMoney(host, buyer);
        const deposits = host.chain.sent().length;
        const { ask } = await dearerAsker(buyer, LONG);
        const replies = [];
        for (let index = 0; index < QUESTIONS; index++)
          replies.push(await ask());
        t.diagnostic(JSON.stringify(replies));
        assert.deepEqual(
          replies,
          replies.map(() => [200, undefined]),
        );
        assert.equal(host.chain.sent().length, deposits);
        assert.deepEqual(
          [dear.generations(), cheap.generations()],
          [QUESTIONS + 1, 1],
        );
        assertCliE2eMoney(await cliE2eMoney(host, buyer), {
          funded,
          charged: second.used + first.used * BigInt(QUESTIONS),
        });
        assert.deepEqual(host.chain.errors(), []);
      } finally {
        await host.close();
      }
    },
  );
