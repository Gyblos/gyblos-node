import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CHAT_ROOMY_CEILINGS,
  chatAnswerCount,
  chatApprovals,
  chatQuestions,
  questionRequests,
  repriceSeller,
} from '../support/cli-e2e-chat';
import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const LOW_CHARGE = '8';
const RISE_QUESTION = 'synthetic question after the price rise';

void test(
  'a seller that raises its price between two questions is refused as PAYMENT_SESSION_PRICE_CHANGED: nothing is charged or sent',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const paid = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW);
      const buyer = await host.buyer([paid], (config) => {
        config.request.priceCeilings = CHAT_ROOMY_CEILINGS;
      });
      const first = await buyer.run(
        ['buyer', 'chat'],
        chatQuestions('synthetic question at the listed price'),
      );
      assert.equal(first.code, 0, first.stderr);
      assert.equal(chatApprovals(first.stdout)[0]?.approvedAtomic, LOW_CHARGE);
      const afterFirst = await buyer.balance();
      const sentBefore = host.chain.sent().length;

      await repriceSeller(host, paid, CLI_E2E_PRICES.HIGH);
      const second = await buyer.run(
        ['buyer', 'chat'],
        chatQuestions(RISE_QUESTION),
      );
      assert.equal(chatAnswerCount(second.stdout), 0, second.stdout);
      assert.deepEqual(chatApprovals(second.stdout), []);
      assert.equal(questionRequests(paid.engine.seen, RISE_QUESTION), 0);
      assert.equal(host.chain.sent().length, sentBefore);
      assert.equal(await buyer.balance(), afterFirst);
      const pool = await buyer.pool();
      assert.equal(pool.length, 1);
      assert.equal(pool[0]!.stored?.snapshot?.cumulativeAtomic, LOW_CHARGE);
      assert.equal(pool[0]!.uncertain, false);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(second.stderr.includes(CLI_E2E.externalBlocked), false);
      assert.equal(host.externalBlocked(), false);
      assert.match(
        second.stdout + second.stderr,
        /PAYMENT_SESSION_PRICE_CHANGED/,
      );
    } finally {
      await host.close();
    }
  },
);
