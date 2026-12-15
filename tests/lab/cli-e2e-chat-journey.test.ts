import assert from 'node:assert/strict';
import { test } from 'node:test';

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

void test(
  'gyblos buyer chat: a paid answer with its charge, then a second question on the same channel',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const paid = await host.seller();
      const buyer = await host.buyer([paid]);
      const funded = await buyer.balance();
      const sentBefore = host.chain.sent().length;

      const chat = await buyer.run(
        ['buyer', 'chat'],
        chatQuestions('synthetic first question', 'synthetic second question'),
      );
      assert.equal(chat.code, 0, chat.stderr);
      assert.equal(chatAnswerCount(chat.stdout), 2, chat.stdout);
      assert.deepEqual(chatApprovals(chat.stdout), [
        {
          approvedAtomic: CHARGE,
          cumulativeAtomic: CHARGE,
          depositAtomic: DEPOSIT_TEXT,
        },
        {
          approvedAtomic: CHARGE,
          cumulativeAtomic: '16',
          depositAtomic: DEPOSIT_TEXT,
        },
      ]);
      assert.equal(
        questionRequests(paid.engine.seen, 'synthetic first question'),
        1,
      );
      assert.equal(
        questionRequests(paid.engine.seen, 'synthetic second question'),
        1,
      );
      assert.equal(host.chain.sent().length, sentBefore + 1);
      assert.equal(await buyer.balance(), funded - DEPOSIT);
      const pool = await buyer.pool();
      assert.equal(pool.length, 1);
      assert.equal(pool[0]!.terms.sellerNodeId, paid.role.nodeId);
      assert.equal(pool[0]!.stored?.snapshot?.state, 'open');
      assert.equal(pool[0]!.stored?.snapshot?.cumulativeAtomic, '16');
      assert.equal(pool[0]!.uncertain, false);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(chat.stderr.includes(CLI_E2E.externalBlocked), false);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a chat that is closed and started again asks on the open channel: no second deposit, no opening progress, the cumulative charge continues',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const paid = await host.seller();
      const buyer = await host.buyer([paid]);
      const funded = await buyer.balance();

      const before = await buyer.run(
        ['buyer', 'chat'],
        chatQuestions('synthetic question before the restart'),
      );
      assert.equal(before.code, 0, before.stderr);
      assert.deepEqual(chatApprovals(before.stdout), [
        {
          approvedAtomic: CHARGE,
          cumulativeAtomic: CHARGE,
          depositAtomic: DEPOSIT_TEXT,
        },
      ]);
      const sentAfterOpen = host.chain.sent().length;

      const after = await buyer.run(
        ['buyer', 'chat'],
        chatQuestions('synthetic question after the restart'),
      );
      assert.equal(after.code, 0, after.stderr);
      assert.equal(chatAnswerCount(after.stdout), 1, after.stdout);
      assert.deepEqual(chatApprovals(after.stdout), [
        {
          approvedAtomic: CHARGE,
          cumulativeAtomic: '16',
          depositAtomic: DEPOSIT_TEXT,
        },
      ]);
      assert.deepEqual(chatProgressSeconds(after.stderr), []);
      assert.equal(
        questionRequests(
          paid.engine.seen,
          'synthetic question before the restart',
        ),
        1,
      );
      assert.equal(
        questionRequests(
          paid.engine.seen,
          'synthetic question after the restart',
        ),
        1,
      );
      assert.equal(before.stderr.includes(CLI_E2E.externalBlocked), false);
      assert.equal(after.stderr.includes(CLI_E2E.externalBlocked), false);
      assert.equal(host.chain.sent().length, sentAfterOpen);
      assert.equal(await buyer.balance(), funded - DEPOSIT);
      const pool = await buyer.pool();
      assert.equal(pool.length, 1);
      assert.equal(pool[0]!.stored?.snapshot?.cumulativeAtomic, '16');
      assert.equal(pool[0]!.uncertain, false);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
