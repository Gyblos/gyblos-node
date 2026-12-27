import assert from 'node:assert/strict';
import type { ServerResponse } from 'node:http';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import {
  PARTIAL,
  READ_MS,
  STOP_OPTIONS,
  stream,
} from '../support/cli-e2e-stop';
import { chunk, contractCompletion, HEADERS } from '../support/fake-openai';

const WAITING = 4;
const ANSWER_MS = 6_000;
const APART_MS = 200;

function slowAnswer(response: ServerResponse) {
  response.writeHead(200, { ...HEADERS, 'content-type': 'text/event-stream' });
  response.write(chunk(PARTIAL));
  setTimeout(
    () =>
      contractCompletion('ok')(
        Object.assign(response, { writeHead: () => response }),
      ),
    ANSWER_MS,
  );
}

for (const offer of [CLI_E2E_OFFERS.FREE, CLI_E2E_OFFERS.PAID])
  void test(
    `${WAITING} ${offer} questions that wait for one seller are all answered, one after another`,
    STOP_OPTIONS,
    async (t) => {
      const host = await cliE2eHost();
      try {
        const seller = await host.seller(
          offer,
          CLI_E2E_PRICES.LOW,
          undefined,
          slowAnswer,
        );
        const buyers = [];
        for (let index = 0; index <= WAITING; index++) {
          const buyer = await host.buyer([seller], (config) => {
            if (offer === CLI_E2E_OFFERS.FREE) config.request.maxAtomic = '0';
          });
          await buyer.start();
          buyers.push(buyer);
        }
        const [first, ...late] = buyers;
        const long = await stream(
          first!,
          'first',
          AbortSignal.timeout(READ_MS),
        );
        const asked = performance.now();
        const seconds = () => Math.round((performance.now() - asked) / 1000);
        const ends = late.map(async (buyer, index) => {
          await delay(index * APART_MS);
          const signal = AbortSignal.timeout(READ_MS);
          const answer = await stream(buyer, `late ${index}`, signal).catch(
            (error: unknown) =>
              assert.fail(
                `late ${index} after ${seconds()} s: ${String(error)}`,
              ),
          );
          assert.match(await answer.rest(), /\[DONE\]/u);
          return seconds();
        });
        assert.match(await long.rest(), /\[DONE\]/u);
        const outcomes = await Promise.allSettled(ends);
        const ended = outcomes.map((outcome) =>
          outcome.status === 'fulfilled'
            ? outcome.value
            : String(outcome.reason),
        );
        t.diagnostic(JSON.stringify(ended));
        assert.deepEqual(
          ended.filter((end) => typeof end === 'string'),
          [],
        );
        assert.equal(seller.generations(), WAITING + 1);
      } finally {
        await host.close();
      }
    },
  );
