import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eAnySeller, cliE2eListed } from '../support/cli-e2e-listed';
import { contractCompletion } from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const ANSWER_MS = 11_000;
const CONVERSATION_MS = 90_000;

void test(
  'every question of a conversation with 11 s answers is answered by the same public seller, with one deposit',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.hostMs },
  async (t) => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.LOW,
        undefined,
        (response) =>
          void delay(ANSWER_MS).then(() => contractCompletion('ok')(response)),
      );
      const buyer = await host.buyer([seller], cliE2eAnySeller(host));
      await cliE2eListed(host, seller);
      await buyer.start();
      const sent = host.chain.sent().length;
      const began = performance.now();
      const outcomes: string[] = [];
      while (performance.now() - began < CONVERSATION_MS) {
        const second = Math.round((performance.now() - began) / 1000);
        const reply = await buyer.ask(`question at ${second}`);
        outcomes.push(
          `${second} s: ${reply.execution ?? JSON.stringify(reply.error)}`,
        );
        if (reply.execution !== 'paid') await delay(1000);
      }
      t.diagnostic(outcomes.join('; '));
      assert.deepEqual(
        outcomes.filter((outcome) => !outcome.endsWith(' s: paid')),
        [],
      );
      assert.equal(host.chain.sent().length, sent + 1);
      assert.equal((await buyer.pool()).length, 1);
    } finally {
      await host.close();
    }
  },
);
