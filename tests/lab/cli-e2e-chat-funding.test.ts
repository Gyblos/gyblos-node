import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import {
  chatAnswerCount,
  chatApprovals,
  chatProgressSeconds,
  chatQuestions,
  questionRequests,
} from '../support/cli-e2e-chat';
import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eHost } from '../support/cli-e2e-host';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const DEPOSIT = 1_000_000n;
const DEPOSIT_TEXT = String(DEPOSIT);
const CHARGE = '8';
const SLOW_DEPOSIT_MS = 6_000;
const SLOW_QUESTION = 'synthetic question during a slow opening';

void test(
  'a slow channel opening prints progress while its transaction is held, then the question is sent once the channel is ready',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const paid = await host.seller();
      const buyer = await host.buyer([paid]);
      const funded = await buyer.balance();
      const sentBefore = host.chain.sent().length;
      let held = false;
      let asksWhileHeld: number | undefined;
      host.chain.beforeSend(async () => {
        if (held) return;
        held = true;
        asksWhileHeld = questionRequests(paid.engine.seen, SLOW_QUESTION);
        await delay(SLOW_DEPOSIT_MS);
      });

      const chat = await buyer.run(
        ['buyer', 'chat'],
        chatQuestions(SLOW_QUESTION),
      );
      assert.equal(chat.code, 0, chat.stderr);
      const seconds = chatProgressSeconds(chat.stderr);
      assert.ok(seconds.length >= 2, chat.stderr);
      assert.deepEqual(
        seconds,
        [...seconds].sort((left, right) => left - right),
      );
      assert.ok(seconds.at(-1)! >= SLOW_DEPOSIT_MS / 1000 - 1, chat.stderr);
      assert.equal(chatAnswerCount(chat.stdout), 1, chat.stdout);
      assert.deepEqual(chatApprovals(chat.stdout), [
        {
          approvedAtomic: CHARGE,
          cumulativeAtomic: CHARGE,
          depositAtomic: DEPOSIT_TEXT,
        },
      ]);
      assert.doesNotMatch(
        chat.stdout,
        /PAYMENT_SESSION_OPENING_PENDING|Error:/,
      );
      assert.equal(asksWhileHeld, 0);
      assert.equal(questionRequests(paid.engine.seen, SLOW_QUESTION), 1);
      assert.equal(host.chain.sent().length, sentBefore + 1);
      assert.equal(await buyer.balance(), funded - DEPOSIT);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(chat.stderr.includes(CLI_E2E.externalBlocked), false);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
