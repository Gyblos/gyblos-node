import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  chatAnswerCount,
  chatApprovals,
  chatQuestions,
} from '../support/cli-e2e-chat';
import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { contractCompletion } from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const LONG_ANSWER_MS = 10_000;
const BUSY = 'The seller is busy with other requests.\n';

void test(
  'a question in the terminal chat waits for a seller that answers another buyer, says so once and is answered',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      let answerMs = 0;
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.LOW,
        undefined,
        (response) =>
          void setTimeout(() => contractCompletion('ok')(response), answerMs),
      );
      const [other, person] = [
        await host.buyer([seller]),
        await host.buyer([seller]),
      ];
      const chat = (question: string) =>
        person.run(
          ['buyer', 'chat', '--seller', seller.role.nodeId],
          chatQuestions(question),
        );
      await other.start();
      assert.equal((await other.ask('first question')).status, 200);
      const opened = await chat('opens the channel');
      assert.equal(chatAnswerCount(opened.stdout), 1, opened.stdout);
      assert.ok(!opened.stderr.includes(BUSY), opened.stderr);

      const before = seller.generations();
      answerMs = LONG_ANSWER_MS;
      const answering = other.ask('long question');
      await cliE2eUntil(
        async () => seller.generations() > before || undefined,
        () => undefined,
        'the long answer has started',
      );
      answerMs = 0;
      const waited = await chat('waits for its turn');
      assert.equal(waited.code, 0, waited.stderr);
      assert.equal(waited.stderr.split(BUSY).length - 1, 1, waited.stderr);
      assert.equal(chatAnswerCount(waited.stdout), 1, waited.stdout);
      assert.equal(chatApprovals(waited.stdout)[0]?.cumulativeAtomic, '16');
      assert.equal((await answering).status, 200);
      assert.equal(seller.generations(), 4);
    } finally {
      await host.close();
    }
  },
);
