import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CHAT_INPUT_BYTES } from '@gyblos/buyer/constants';

import { chatQuestions, questionRequests } from '../support/cli-e2e-chat';
import { CLI_E2E } from '../support/cli-e2e-constants';
import { CLI_E2E_OFFERS, cliE2eHost } from '../support/cli-e2e-host';
import { CONTRACT_TEXT } from '../support/engine-contract';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const ANSWER = CONTRACT_TEXT.join('');
const QUESTION = 'synthetic json question';
const TOO_LONG = 'x'.repeat(CHAT_INPUT_BYTES + 1);

interface ChatDocument {
  ok: boolean;
  code?: string;
  data?: { text?: string };
  detail?: { code?: string | null; gyblos_never_sent?: boolean };
}

void test(
  'gyblos buyer chat --json: stdout carries only result documents, a rejected question is a failure document, the conversation goes to stderr',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const free = await host.seller(CLI_E2E_OFFERS.FREE);
      const buyer = await host.buyer([free]);

      const chat = await buyer.run(
        ['buyer', 'chat', '--json', '--seller', free.role.nodeId],
        chatQuestions(TOO_LONG, QUESTION),
      );
      assert.equal(chat.code, 0, chat.stderr);
      const documents = chat.stdout
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line) as ChatDocument);
      assert.equal(documents.length, 2, chat.stdout);
      assert.equal(documents[0]!.ok, false);
      assert.equal(documents[0]!.code, 'CLI_USAGE');
      assert.equal(documents[0]!.detail?.code, 'BUYER_CHAT_REJECTED');
      assert.equal(documents[0]!.detail?.gyblos_never_sent, true);
      assert.equal(documents[1]!.ok, true, chat.stdout);
      assert.equal(documents[1]!.data?.text, ANSWER);
      assert.match(chat.stderr, /^Model: /m);
      assert.ok(chat.stderr.includes('You: '), chat.stderr);
      assert.ok(chat.stderr.includes(ANSWER), chat.stderr);
      assert.equal(questionRequests(free.engine.seen, TOO_LONG), 0);
      assert.equal(questionRequests(free.engine.seen, QUESTION), 1);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
