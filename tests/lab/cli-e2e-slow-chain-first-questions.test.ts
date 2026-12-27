import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PAID_BUYER } from '@gyblos/buyer/constants';
import { ROUTES } from '@gyblos/config';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { CLI_E2E_MODEL } from '../support/cli-e2e-host';
import { assertCliE2eMoney, cliE2eMoney } from '../support/cli-e2e-money';
import { CLI_E2E_SLOW, cliE2eSlowHost } from '../support/cli-e2e-slow';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const { charge, deposit } = CLI_E2E_SLOW;
const QUESTIONS = 4;
const MAX_TOKENS = 16;

for (const asker of ['the owner', 'an API key'] as const)
  void test(
    `on a slow chain, four first questions at once from ${asker} are all answered with the one deposit that is opening`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
    async (t) => {
      const { host, paid, buyer, deposits } = await cliE2eSlowHost(2, deposit);
      try {
        await buyer.start();
        const secret = async () => {
          const made = await buyer.run([
            'buyer',
            'keys',
            'create',
            'parallel',
            '--limit',
            '0.01',
            '--json',
          ]);
          const { data }: { data: { secret: string } } = JSON.parse(
            made.stdout,
          );
          return data.secret;
        };
        const token =
          asker === 'the owner' ? await buyer.token() : await secret();
        const ask = async (index: number) => {
          const started = performance.now();
          const response = await fetch(buyer.url + ROUTES.inference, {
            method: 'POST',
            headers: {
              authorization: `${PAID_BUYER.authScheme} ${token}`,
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              model: CLI_E2E_MODEL,
              messages: [
                { role: 'user', content: `synthetic question ${index}` },
              ],
              max_tokens: MAX_TOKENS,
            }),
          });
          const { error }: { error?: { code: string } } = await response.json();
          return {
            status: response.status,
            code: error?.code,
            ms: Math.round(performance.now() - started),
          };
        };
        const replies = await Promise.all(
          Array.from({ length: QUESTIONS }, (_, index) => ask(index)),
        );
        t.diagnostic(JSON.stringify(replies));
        assert.deepEqual(
          replies.map(({ status, code }) => [status, code]),
          replies.map(() => [200, undefined]),
        );
        assert.equal(deposits(), 1);
        assert.deepEqual(paid.map((seller) => seller.generations()).sort(), [
          0,
          QUESTIONS,
        ]);
        const money = await cliE2eMoney(host, buyer);
        assertCliE2eMoney(money, {
          funded: deposit,
          charged: charge * BigInt(QUESTIONS),
        });
        assert.deepEqual(host.chain.errors(), []);
        assert.equal(host.externalBlocked(), false);
      } finally {
        await host.close();
      }
    },
  );
