import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PAID_BUYER } from '@gyblos/buyer/constants';
import { ROUTES } from '@gyblos/config';
import { SOLANA_NETWORKS } from '@gyblos/config/network';

import { cliE2eApiKey } from '../support/cli-e2e-ask';
import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { assertCliE2eMoney, cliE2eMoney } from '../support/cli-e2e-money';
import { cliE2eSellerConfig } from '../support/cli-e2e-setup';
import { CLI_E2E_SLOW, cliE2eSlow } from '../support/cli-e2e-slow';
import type { Buyer } from '../support/cli-e2e-stop';
import { contractCompletion } from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const AT_ONCE = 6;
const PER_MINUTE = 4;
const MINUTE_MS = 60_000;
const KEY_LIMIT = '230';
const ANSWER_MS = 2_000;
const LONG_ANSWER = 128;

async function ask(
  buyer: Pick<Buyer, 'url' | 'token'>,
  content: string,
  secret?: string,
  maxTokens = 16,
) {
  const response = await fetch(buyer.url + ROUTES.inference, {
    method: 'POST',
    signal: AbortSignal.timeout(3 * MINUTE_MS),
    headers: {
      authorization: `${PAID_BUYER.authScheme} ${secret ?? (await buyer.token())}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: CLI_E2E_MODEL,
      messages: [{ role: 'user', content }],
      max_tokens: maxTokens,
    }),
  });
  return `${response.status} ${response.ok ? '' : await response.text()}`;
}

void test(
  "six questions at once to one seller are all answered and charged once, also when they pass the seller's limit per minute",
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: 4 * CLI_E2E.caseMs },
  async (t) => {
    const host = await cliE2eHost({}, undefined, undefined, 5 * MINUTE_MS);
    try {
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.LOW,
        undefined,
        undefined,
        {
          config: (indexUrl, engineUrl) =>
            cliE2eSellerConfig(
              SOLANA_NETWORKS.MAINNET,
              indexUrl,
              engineUrl,
              CLI_E2E_OFFERS.PAID,
              CLI_E2E_PRICES.LOW,
            ) + `\n[limits]\nrequests_per_minute = ${PER_MINUTE}\n`,
        },
      );
      const buyer = await host.buyer([seller]);
      const funded = await buyer.balance();
      cliE2eSlow(host);
      await buyer.start();
      const started = performance.now();
      const answers = await Promise.all(
        Array.from({ length: AT_ONCE }, (_, index) =>
          ask(buyer, `question ${index}`),
        ),
      );
      const ms = Math.round(performance.now() - started);
      t.diagnostic(`answered in ${ms} ms`);
      assert.deepEqual(answers, Array(AT_ONCE).fill('200 '));
      assertCliE2eMoney(await cliE2eMoney(host, buyer), {
        funded,
        charged: CLI_E2E_SLOW.charge * BigInt(AT_ONCE),
      });
      assert.equal(seller.generations(), AT_ONCE);
      assert.equal((await buyer.pool()).length, 1);
      assert.doesNotMatch(buyer.current().stderr(), /retry/iu);
      assert.deepEqual(host.chain.errors(), []);
    } finally {
      await host.close();
    }
  },
);

void test(
  'six questions at once with a key whose limit one of them holds are all answered, and the key never passes its limit',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: 4 * CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost({}, undefined, undefined, 5 * MINUTE_MS);
    try {
      const seller = () =>
        host.seller(
          CLI_E2E_OFFERS.PAID,
          CLI_E2E_PRICES.LOW,
          undefined,
          (response) =>
            void setTimeout(contractCompletion('ok'), ANSWER_MS, response),
        );
      const buyer = await host.buyer([await seller(), await seller()]);
      const funded = await buyer.balance();
      await buyer.start();
      const key = await cliE2eApiKey(buyer, KEY_LIMIT);
      const answers = await Promise.all(
        Array.from({ length: AT_ONCE }, (_, index) =>
          ask(buyer, `question ${index}`, key.secret, LONG_ANSWER),
        ),
      );
      assert.deepEqual(answers, Array(AT_ONCE).fill('200 '));
      const charged = CLI_E2E_SLOW.charge * BigInt(AT_ONCE);
      assertCliE2eMoney(await cliE2eMoney(host, buyer), { funded, charged });
      const { limitAtomic, spentAtomic, reservedAtomic } =
        (await key.listed())!;
      assert.deepEqual(
        { limitAtomic, spentAtomic, reservedAtomic },
        {
          limitAtomic: KEY_LIMIT,
          spentAtomic: String(charged),
          reservedAtomic: '0',
        },
      );
    } finally {
      await host.close();
    }
  },
);
