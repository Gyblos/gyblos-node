import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PAID_BUYER } from '@gyblos/buyer/constants';
import { ROUTES } from '@gyblos/config';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { BUYER_BUSY_POLICIES } from '@gyblos/core/constants';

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
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const PER_MINUTE = 2;
const PLACES = 4;
const MINUTE_MS = 60_000;
const WAITED_MS = 5_000;
const MOST = 5;
const PHRASE =
  /^You reached this seller's limit of questions per minute\. Your question was not sent and nothing was charged\. Ask again in (\d+) s\.$/u;

async function ask(buyer: Buyer, content: string) {
  const started = performance.now();
  const response = await fetch(buyer.url + ROUTES.inference, {
    method: 'POST',
    signal: AbortSignal.timeout(3 * MINUTE_MS),
    headers: {
      authorization: `${PAID_BUYER.authScheme} ${await buyer.token()}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: CLI_E2E_MODEL,
      messages: [{ role: 'user', content }],
      max_tokens: 16,
    }),
  });
  const { error }: { error?: Record<string, unknown> } = await response.json();
  return {
    status: response.status,
    retryAfter: Number(response.headers.get('retry-after')),
    error,
    ms: performance.now() - started,
  };
}

void test(
  "a buyer over the seller's limit per minute waits and is answered, or is told when to ask again, and only answers are charged",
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
            ) +
            `\n[limits]\nrequests_per_minute = ${PER_MINUTE}\nmax_concurrent_requests = ${PLACES}\n`,
        },
      );
      const waiting = await host.buyer([seller]);
      const refusing = await host.buyer([seller], (config) => {
        config.routing = parseBuyerRoutingPolicy({
          onBusy: BUYER_BUSY_POLICIES.REJECT,
        });
      });
      const funded = await waiting.balance();
      cliE2eSlow(host);
      await Promise.all([waiting.start(), refusing.start()]);

      const untilLimit = async (buyer: Buyer) => {
        for (let answered = 0; answered < MOST; answered++) {
          const reply = await ask(buyer, `question ${answered}`);
          if (reply.status !== 200) return { answered, reply };
          const { ms } = reply;
          if (answered >= PER_MINUTE && ms > WAITED_MS)
            return { answered: answered + 1, reply };
        }
        return assert.fail('The limit was never reached.');
      };
      const [waited, refused] = await Promise.all([
        untilLimit(waiting),
        untilLimit(refusing),
      ]);

      assert.equal(waited.reply.status, 200, JSON.stringify(waited));
      assert.ok(waited.reply.ms < MINUTE_MS + WAITED_MS);
      assert.equal(refused.reply.status, 429, JSON.stringify(refused));
      assert.ok(refused.answered >= PER_MINUTE, JSON.stringify(refused));
      const { error, retryAfter } = refused.reply;
      assert.equal(error?.code, 'SELLER_RATE_LIMITED');
      const wait = PHRASE.exec(String(error?.message))?.[1];
      assert.equal(Number(wait), retryAfter);
      assert.ok(retryAfter >= 1 && retryAfter <= 60);
      t.diagnostic(
        `waited ${Math.round(waited.reply.ms)} ms; refused with ${wait} s`,
      );

      for (const [buyer, answers] of [
        [waiting, waited.answered],
        [refusing, refused.answered],
      ] as const)
        assertCliE2eMoney(await cliE2eMoney(host, buyer), {
          funded,
          charged: CLI_E2E_SLOW.charge * BigInt(answers),
        });
      assert.equal(seller.generations(), waited.answered + refused.answered);
      for (const buyer of [waiting, refusing])
        assert.doesNotMatch(buyer.current().stderr(), /retry/iu);
      assert.deepEqual(host.chain.errors(), []);
    } finally {
      await host.close();
    }
  },
);
