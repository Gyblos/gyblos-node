import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PAID_BUYER } from '@gyblos/buyer/constants';
import { ROUTES } from '@gyblos/config';
import { entryDeposit } from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { CHAT_ROOMY_CEILINGS } from '../support/cli-e2e-chat';
import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { assertCliE2eMoney, cliE2eMoney } from '../support/cli-e2e-money';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { chunk, DONE, finish, usage } from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const SMALL = 12_000n;
const LATER = 990_000n;
const LITTLE = 100_000n;
const WORDS = 500;
const MIDDLE = '12345'.repeat(WORDS);
const LONG = '12345'.repeat(1_000);
const MAX_TOKENS = 200;

type Host = Awaited<ReturnType<typeof cliE2eHost>>;
type Buyer = Awaited<ReturnType<Host['buyer']>>;

async function ask(buyer: Buyer, content: string) {
  const response = await fetch(buyer.url + ROUTES.inference, {
    method: 'POST',
    signal: AbortSignal.timeout(CLI_E2E.caseMs),
    headers: {
      authorization: `${PAID_BUYER.authScheme} ${await buyer.token()}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: CLI_E2E_MODEL,
      messages: [{ role: 'user', content }],
      max_tokens: MAX_TOKENS,
    }),
  });
  const { error }: { error?: { code?: string } } = await response.json();
  return [response.status, error?.code];
}

const CASES = {
  recharged:
    'a channel opened with a small deposit and recharged later pays for a question larger than its first deposit',
  used: 'a small channel is recharged for a larger question when the wallet has more money but not a full deposit',
  unused:
    'a small channel that never paid is replaced for a larger question once the wallet has money again',
} as const;

for (const [moment, name] of Object.entries(CASES))
  void test(
    `gyblos buyer: ${name}`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
    async (t) => {
      const host = await cliE2eHost();
      try {
        let read = 20;
        const seller = await host.seller(
          CLI_E2E_OFFERS.PAID,
          CLI_E2E_PRICES.MID,
          undefined,
          (response) =>
            void response
              .writeHead(200, { 'content-type': 'text/event-stream' })
              .end(chunk('ok') + finish() + usage(read, 2) + DONE),
        );
        const buyer = await host.buyer(
          [seller],
          (config) => {
            Object.assign(config.request, {
              priceCeilings: CHAT_ROOMY_CEILINGS,
              maxTokens: MAX_TOKENS,
            });
          },
          { usdcAtomic: SMALL, desktopChosenPrices: true },
        );
        const unused = moment === 'unused';
        await buyer.start(
          unused ? ['--prepare', '--seller', seller.role.nodeId] : [],
        );
        if (!unused)
          assert.deepEqual(await ask(buyer, 'short'), [200, undefined]);
        const opened = await cliE2eUntil(
          async () => {
            const [row] = await buyer.pool();
            return row?.stored?.snapshot.state === SESSION_STATES.OPEN
              ? row
              : undefined;
          },
          () => undefined,
          'the small channel is open',
        );
        assert.equal(entryDeposit(opened), String(SMALL));
        const later = moment === 'used' ? LITTLE : LATER;
        await host.chain.fund(buyer.role.buyer, 0n, later);
        if (moment === 'recharged') {
          read = WORDS;
          assert.deepEqual(await ask(buyer, MIDDLE), [200, undefined]);
          await cliE2eUntil(
            async () => {
              const [row] = await buyer.pool();
              return entryDeposit(row!) === String(SMALL) ? undefined : true;
            },
            () => undefined,
            'the channel is recharged',
          );
        }
        const replies = [];
        for (let index = 0; index < 2; index++)
          replies.push(await ask(buyer, LONG));
        t.diagnostic(JSON.stringify(replies));
        assert.deepEqual(replies, [
          [200, undefined],
          [200, undefined],
        ]);
        const money = await cliE2eMoney(host, buyer);
        assertCliE2eMoney(money, {
          funded: SMALL + later,
          charged: money.used,
        });
        assert.deepEqual(host.chain.errors(), []);
      } finally {
        await host.close();
      }
    },
  );
