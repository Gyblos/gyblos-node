import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { batchDeferred } from '../support/batch-deferred';
import { CHAT_ROOMY_CEILINGS } from '../support/cli-e2e-chat';
import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  DEARER_DEPOSIT,
  DEARER_MARKETS,
  dearerAsker,
  dearerPerson,
} from '../support/cli-e2e-dearer';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eListed } from '../support/cli-e2e-listed';
import { assertCliE2eMoney, cliE2eMoney } from '../support/cli-e2e-money';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { contractCompletion } from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const QUESTIONS = 8;
const BUSY_MS = 10_000;

for (const market of DEARER_MARKETS)
  void test(
    `gyblos buyer, ${market}: with all the money in the open channel of a dearer seller, every question is answered there and no new deposit is asked for`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
    async (t) => {
      const host = await cliE2eHost();
      try {
        const { HIGH, LOW } = CLI_E2E_PRICES;
        const dear = await host.seller(CLI_E2E_OFFERS.PAID, HIGH);
        const cheap = await host.seller(CLI_E2E_OFFERS.PAID, LOW);
        const buyer = await dearerPerson(host, [dear, cheap], market);
        await buyer.start();
        const { ask, choose } = await dearerAsker(buyer);
        assert.deepEqual(await choose(dear), [200, undefined]);
        const first = await cliE2eMoney(host, buyer);
        const deposits = host.chain.sent().length;
        const replies = [];
        for (let index = 0; index < QUESTIONS; index++)
          replies.push(await ask());
        t.diagnostic(JSON.stringify(replies));
        assert.deepEqual(
          replies,
          replies.map(() => [200, undefined]),
        );
        assert.equal(host.chain.sent().length, deposits);
        assert.deepEqual(
          [dear.generations(), cheap.generations()],
          [QUESTIONS + 1, 0],
        );
        assertCliE2eMoney(await cliE2eMoney(host, buyer), {
          funded: DEARER_DEPOSIT,
          charged: first.used * BigInt(QUESTIONS + 1),
        });
        assert.deepEqual(host.chain.errors(), []);
        assert.equal(host.externalBlocked(), false);
      } finally {
        await host.close();
      }
    },
  );

for (const market of DEARER_MARKETS)
  void test(
    `gyblos buyer, ${market}: a question waits for the dearer seller that holds the money while it answers another buyer`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
    async () => {
      const host = await cliE2eHost();
      try {
        const { HIGH, LOW } = CLI_E2E_PRICES;
        let answer = Promise.resolve();
        const dear = await host.seller(
          CLI_E2E_OFFERS.PAID,
          HIGH,
          undefined,
          (response) =>
            void answer.then(() => contractCompletion('ok')(response)),
        );
        const cheap = await host.seller(CLI_E2E_OFFERS.PAID, LOW);
        const other = await host.buyer([dear], (config) => {
          Object.assign(config.request, { priceCeilings: CHAT_ROOMY_CEILINGS });
        });
        const buyer = await dearerPerson(host, [dear, cheap], market);
        for (const seller of [dear, cheap]) await cliE2eListed(host, seller);
        await Promise.all([other.start(), buyer.start()]);
        const { ask, choose } = await dearerAsker(buyer);
        assert.deepEqual(await choose(dear), [200, undefined]);
        assert.equal((await other.ask('opens its channel')).status, 200);
        const before = dear.generations();
        const long = batchDeferred<void>();
        answer = long.promise;
        const answering = other.ask('long question');
        await cliE2eUntil(
          async () => dear.generations() > before || undefined,
          () => undefined,
          'the long answer has started',
        );
        answer = Promise.resolve();
        const waiting = ask();
        await delay(BUSY_MS);
        long.resolve();
        const answered = await answering;
        assert.deepEqual(await waiting, [200, undefined]);
        assert.equal(answered.status, 200);
        assert.equal(cheap.generations(), 0);
      } finally {
        await host.close();
      }
    },
  );
