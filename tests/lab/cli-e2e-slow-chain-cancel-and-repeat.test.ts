import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { PAID_BUYER } from '@gyblos/buyer/constants';
import { ROUTES } from '@gyblos/config';

import { batchDeferred } from '../support/batch-deferred';
import { CLI_E2E } from '../support/cli-e2e-constants';
import { CLI_E2E_MODEL } from '../support/cli-e2e-host';
import { assertCliE2eMoney, cliE2eMoney } from '../support/cli-e2e-money';
import { CLI_E2E_SLOW, cliE2eSlowHost } from '../support/cli-e2e-slow';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const { charge, deposit } = CLI_E2E_SLOW;
const MAX_TOKENS = 16;
const SELLERS = 4;
const SENT_MS = 500;

for (const questions of [1, 4])
  void test(
    `on a slow chain, ${questions === 1 ? 'a question' : 'four questions'} cancelled while the deposit is sent and asked again use that deposit`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
    async (t) => {
      const { host, buyer, deposits } = await cliE2eSlowHost(SELLERS, deposit);
      try {
        await buyer.start();
        const sending = batchDeferred<void>();
        host.chain.beforeSend(async () => sending.resolve());
        const token = await buyer.token();
        const ask = async (content: string, signal?: AbortSignal) => {
          const started = performance.now();
          const response = await fetch(buyer.url + ROUTES.inference, {
            method: 'POST',
            headers: {
              authorization: `${PAID_BUYER.authScheme} ${token}`,
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              model: CLI_E2E_MODEL,
              messages: [{ role: 'user', content }],
              max_tokens: MAX_TOKENS,
            }),
            signal,
          });
          const { error }: { error?: { code: string } } = await response.json();
          return {
            status: response.status,
            code: error?.code,
            ms: Math.round(performance.now() - started),
          };
        };
        const together = (signal?: AbortSignal) =>
          Array.from({ length: questions }, (_, index) =>
            ask(`synthetic question ${index}`, signal),
          );
        const stop = new AbortController();
        const cancelled = Promise.allSettled(together(stop.signal));
        await sending.promise;
        await delay(SENT_MS);
        stop.abort();
        assert.deepEqual(
          (await cancelled).map(({ status }) => status),
          Array.from({ length: questions }, () => 'rejected'),
        );
        const replies = await Promise.all(together());
        t.diagnostic(JSON.stringify(replies));
        assert.deepEqual(
          replies.map(({ status, code }) => [status, code]),
          replies.map(() => [200, undefined]),
        );
        assert.equal(deposits(), 1);
        assertCliE2eMoney(await cliE2eMoney(host, buyer), {
          funded: deposit,
          charged: charge * BigInt(questions),
        });
        assert.deepEqual(host.chain.errors(), []);
        assert.equal(host.externalBlocked(), false);
      } finally {
        await host.close();
      }
    },
  );
