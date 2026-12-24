import assert from 'node:assert/strict';
import { test } from 'node:test';

import { chatAnswerCount, chatQuestions } from '../support/cli-e2e-chat';
import { cliE2eSendSignal } from '../support/cli-e2e-clock';
import { CLI_E2E } from '../support/cli-e2e-constants';
import { assertCliE2eMoney, cliE2eMoney } from '../support/cli-e2e-money';
import {
  CLI_E2E_SLOW,
  cliE2eChat,
  cliE2eSlowHost,
} from '../support/cli-e2e-slow';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

for (const signal of ['SIGINT', 'SIGKILL'] as const)
  void test(
    `a chat ended with ${signal} while its channel opens answers the same question when it starts again`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
    async () => {
      const { host, buyer, funded, deposits } = await cliE2eSlowHost();
      try {
        const chat = cliE2eChat(buyer);
        await cliE2eUntil(
          chat.prompted,
          () => chat.finished()?.stderr,
          'the chat prompt',
        );
        const sending = cliE2eSendSignal();
        host.chain.beforeSend(async () => sending.arrive());
        chat.say('synthetic question');
        await sending.arrived;
        await chat.stop(signal);
        const again = await buyer.run(
          ['buyer', 'chat'],
          chatQuestions('synthetic question'),
        );
        assert.equal(
          chatAnswerCount(again.stdout),
          1,
          again.stdout + again.stderr,
        );
        assert.equal(again.code, 0);
        assert.equal(deposits(), 1);
        assertCliE2eMoney(await cliE2eMoney(host, buyer), {
          funded,
          charged: CLI_E2E_SLOW.charge,
        });
        assert.deepEqual(host.chain.errors(), []);
      } finally {
        await host.close();
      }
    },
  );
