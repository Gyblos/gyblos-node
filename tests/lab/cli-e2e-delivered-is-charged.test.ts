import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { assertCliE2eMoney, cliE2eMoney } from '../support/cli-e2e-money';
import { CLI_E2E_SLOW } from '../support/cli-e2e-slow';
import { contractCompletion } from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const BUYERS = 3;
const QUESTIONS = 7;
const ANSWER_MS = [40, 130, 70, 190, 100, 160, 55] as const;

void test(
  'several buyers that ask one seller at the same time are charged exactly for the answers they receive',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      let served = 0;
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.LOW,
        undefined,
        (response) =>
          void setTimeout(
            () => contractCompletion('ok')(response),
            ANSWER_MS[served++ % ANSWER_MS.length],
          ),
      );
      const buyers = await Promise.all(
        Array.from({ length: BUYERS }, async () => {
          const buyer = await host.buyer([seller], (config) => {
            config.pinnedNodeId = seller.role.nodeId;
          });
          const funded = await buyer.balance();
          await buyer.start();
          return { ...buyer, funded };
        }),
      );
      for (const buyer of buyers)
        assert.equal((await buyer.ask('first question')).status, 200);
      const delivered = await Promise.all(
        buyers.map(async (buyer, index) => {
          let answers = 1;
          for (let asked = 1; asked < QUESTIONS; asked++) {
            const reply = await buyer.ask(`question ${asked} of ${index}`);
            if (reply.status === 200) answers++;
          }
          return answers;
        }),
      );
      for (const [index, buyer] of buyers.entries())
        assertCliE2eMoney(await cliE2eMoney(host, buyer), {
          funded: buyer.funded,
          charged: BigInt(delivered[index]!) * CLI_E2E_SLOW.charge,
        });
      assert.deepEqual(delivered, Array(BUYERS).fill(QUESTIONS));
      assert.equal(seller.generations(), BUYERS * QUESTIONS);
    } finally {
      await host.close();
    }
  },
);
