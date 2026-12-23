import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SELLER_DISCOVERY } from '@gyblos/config';
import { PUBLIC_RECORD_LIMITS } from '@gyblos/protocol/constants';

import { batchDeferred } from '../support/batch-deferred';
import {
  chatAnswerCount,
  chatApprovals,
  chatQuestions,
} from '../support/cli-e2e-chat';
import { CLI_E2E, CLI_E2E_ENV } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eOutcome, cliE2eStart } from '../support/cli-e2e-process';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { contractCompletion } from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const BUSY = 'The seller is busy with other requests.\n';
const LISTED_THROUGHOUT = {
  [CLI_E2E_ENV.catalogMs]: String(PUBLIC_RECORD_LIMITS.catalogLifetimeMs),
  [CLI_E2E_ENV.publishTickMs]: String(SELLER_DISCOVERY.maxRetryMs),
};

void test(
  'a question in the terminal chat waits for a seller that answers another buyer, says so once and is answered',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost(LISTED_THROUGHOUT);
    try {
      let answer = Promise.resolve();
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.LOW,
        undefined,
        (response) =>
          void answer.then(() => contractCompletion('ok')(response)),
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
      const long = batchDeferred<void>();
      answer = long.promise;
      const answering = other.ask('long question');
      await cliE2eUntil(
        async () => seller.generations() > before || undefined,
        () => undefined,
        'the long answer has started',
      );
      answer = Promise.resolve();
      const waiting = cliE2eStart(
        ['buyer', 'chat', '--seller', seller.role.nodeId],
        {
          cwd: person.home.root,
          env: person.env,
          answers: chatQuestions('waits for its turn'),
        },
      );
      await cliE2eUntil(
        async () => waiting.stderr().includes(BUSY) || undefined,
        () => waiting.finished()?.stderr,
        'the chat says that the seller is busy',
      );
      long.resolve();
      const waited = await cliE2eOutcome(waiting);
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
