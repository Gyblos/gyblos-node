import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import { batchPoolPathsIn } from '@gyblos/config/home-payments';

import { chatQuestions } from '../support/cli-e2e-chat';
import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eHost } from '../support/cli-e2e-host';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

void test(
  'a question asked with damaged payment records says it was never sent and that the records could not be read',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller();
      const buyer = await host.buyer([seller]);
      await buyer.start();
      assert.equal((await buyer.ask('before')).execution, 'paid');
      assert.equal((await buyer.current().stop()).code, 0);
      const { state } = batchPoolPathsIn(buyer.env);
      await writeFile(state, '{damaged');
      const generations = seller.generations();
      const sent = host.chain.sent().length;

      const chat = await buyer.run(
        ['buyer', 'chat', '--json'],
        chatQuestions('after'),
      );
      assert.equal(seller.generations(), generations);
      assert.equal(host.chain.sent().length, sent);
      assert.equal(await readFile(state, 'utf8'), '{damaged');
      const [document] = chat.stdout.trim().split('\n');
      const failure = JSON.parse(document!) as {
        ok: boolean;
        message: string;
        detail: { code: string; gyblos_never_sent: boolean };
      };
      assert.equal(failure.ok, false);
      assert.equal(failure.detail.gyblos_never_sent, true, document);
      assert.match(failure.message, /payment records/i);
      assert.doesNotMatch(failure.message, /may have been sent/i);
    } finally {
      await host.close();
    }
  },
);
