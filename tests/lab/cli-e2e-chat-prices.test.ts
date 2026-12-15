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

const DEPOSIT = 1_000_000n;
const DEPOSIT_TEXT = String(DEPOSIT);
const LOW_CHARGE = '8';
const DROP_QUESTION = 'synthetic question after the price drop';

void test(
  'a seller that lowers its price is paid at the lower price on the same channel, and the question is not blocked',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const paid = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.HIGH);
      const buyer = await host.buyer([paid], (config) => {
        config.request.priceCeilings = CHAT_ROOMY_CEILINGS;
      });
      const funded = await buyer.balance();
      const first = await buyer.run(
        ['buyer', 'chat'],
        chatQuestions('synthetic question at the high price'),
      );
      assert.equal(first.code, 0, first.stderr);
      const [opened] = chatApprovals(first.stdout);
      assert.equal(opened?.depositAtomic, DEPOSIT_TEXT);
      const highCharge = opened!.approvedAtomic;
      assert.ok(BigInt(highCharge) > BigInt(LOW_CHARGE), first.stdout);
      assert.equal(first.stderr.includes(CLI_E2E.externalBlocked), false);
      assert.equal(
        questionRequests(
          paid.engine.seen,
          'synthetic question at the high price',
        ),
        1,
      );
      const sentBefore = host.chain.sent().length;

      await repriceSeller(host, paid, CLI_E2E_PRICES.LOW);
      const second = await buyer.run(
        ['buyer', 'chat'],
        chatQuestions(DROP_QUESTION),
      );
      assert.equal(second.code, 0, second.stderr);
      assert.equal(chatAnswerCount(second.stdout), 1, second.stdout);
      assert.deepEqual(chatApprovals(second.stdout), [
        {
          approvedAtomic: LOW_CHARGE,
          cumulativeAtomic: String(BigInt(highCharge) + BigInt(LOW_CHARGE)),
          depositAtomic: DEPOSIT_TEXT,
        },
      ]);
      assert.doesNotMatch(
        second.stdout + second.stderr,
        /PAYMENT_SESSION_PRICE_CHANGED/,
      );
      assert.equal(questionRequests(paid.engine.seen, DROP_QUESTION), 1);
      assert.equal(host.chain.sent().length, sentBefore);
      assert.equal(await buyer.balance(), funded - DEPOSIT);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(second.stderr.includes(CLI_E2E.externalBlocked), false);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
