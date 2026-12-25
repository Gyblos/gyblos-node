import assert from 'node:assert/strict';
import { test } from 'node:test';

import { cliE2eApiKey } from '../support/cli-e2e-ask';
import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eHost } from '../support/cli-e2e-host';
import { cliE2eAnySeller, cliE2eListed } from '../support/cli-e2e-listed';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const KEY_LIMIT = '1000000';
const RESTS = /connect CONTROL_CANCELLED retry_in=/;
const CLOSING = { misses: 3, waitedMs: 5_000 } as const;

for (const from of ['the list', 'the settings'] as const)
  void test(
    `the only seller, from ${from}, answers after it comes back from a crash, once its old connection has closed`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
    async () => {
      const host = await cliE2eHost();
      try {
        const seller = await host.seller();
        await cliE2eListed(host, seller);
        const buyer = await host.buyer(
          [seller],
          from === 'the list' ? cliE2eAnySeller(host) : undefined,
        );
        await buyer.start();
        const key = await cliE2eApiKey(buyer, KEY_LIMIT);
        const asker = from === 'the list' ? key : buyer;
        assert.equal((await asker.ask('synthetic question')).status, 200);

        await seller.current().stop('SIGKILL');
        await cliE2eUntil(
          async () => {
            const missed = await asker.ask(
              'synthetic question while it is off',
            );
            assert.deepEqual([missed.status, missed.neverSent], [503, true]);
            return RESTS.test(buyer.current().stderr()) || undefined;
          },
          () => buyer.current().finished()?.stderr,
          'the buyer could not reach the seller and lets it rest',
        );
        await seller.start();
        for (let misses = 0; ; misses++) {
          const asked = performance.now();
          const reply = await asker.ask('synthetic question once it is back');
          if (reply.execution === 'paid') break;
          const waitedMs = performance.now() - asked;
          const seen = JSON.stringify({
            reply,
            waitedMs,
            misses,
            buyer: buyer.current().stderr(),
          });
          assert.deepEqual([reply.status, reply.neverSent], [503, true], seen);
          assert.ok(waitedMs >= CLOSING.waitedMs, seen);
          assert.ok(misses < CLOSING.misses, seen);
        }
        assert.equal(seller.generations(), 2);
        assert.deepEqual(host.chain.errors(), []);
      } finally {
        await host.close();
      }
    },
  );
