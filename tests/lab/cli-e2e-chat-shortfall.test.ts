import assert from 'node:assert/strict';
import { test } from 'node:test';

import { EXIT } from '@gyblos/node-app/constants';

import {
  chatAnswerCount,
  chatApprovals,
  chatQuestions,
} from '../support/cli-e2e-chat';
import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eHost } from '../support/cli-e2e-host';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const BELOW_MINIMUM_DEPOSIT = 9_999n;

void test(
  'a wallet below the minimum deposit is refused before any send, with the shortfall, the deposit address and exit code 3, and no seller engine is called',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const first = await host.seller();
      const second = await host.seller();
      const buyer = await host.buyer([first, second], undefined, {
        usdcAtomic: BELOW_MINIMUM_DEPOSIT,
      });
      const funded = await buyer.balance();
      assert.equal(funded, BELOW_MINIMUM_DEPOSIT);
      const sentBefore = host.chain.sent().length;
      const generationsBefore = [first.generations(), second.generations()];

      const chat = await buyer.run(
        ['buyer', 'chat'],
        chatQuestions('synthetic question with a shortfall'),
      );
      assert.equal(
        chat.code,
        EXIT.buyerWalletShortfall,
        chat.stdout + chat.stderr,
      );
      assert.ok(chat.stdout.includes(`Deposit USDC to: ${buyer.role.buyer}`));
      assert.equal(chatAnswerCount(chat.stdout), 0, chat.stdout);
      assert.deepEqual(chatApprovals(chat.stdout), []);
      assert.equal(host.chain.sent().length, sentBefore);
      assert.deepEqual(
        [first.generations(), second.generations()],
        generationsBefore,
      );
      assert.equal(await buyer.balance(), funded);
      assert.deepEqual(await buyer.pool(), []);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(chat.stderr.includes(CLI_E2E.externalBlocked), false);
      assert.equal(host.externalBlocked(), false);
      assert.match(
        chat.stdout,
        /Not enough USDC to open a channel: need 1\.00 USDC, you have 0\.00 USDC \(mainnet\)\./,
      );
    } finally {
      await host.close();
    }
  },
);
