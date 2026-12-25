import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PAID_BUYER } from '@gyblos/buyer/constants';
import { ROUTES } from '@gyblos/config';
import { BUYER_API } from '@gyblos/protocol/buyer-api';

import { CHAT_ROOMY_CEILINGS } from '../support/cli-e2e-chat';
import { CLI_E2E } from '../support/cli-e2e-constants';
import { sellerChoice } from '../support/cli-e2e-cut-answer';
import {
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eAnySeller, cliE2eListed } from '../support/cli-e2e-listed';
import { assertCliE2eMoney, cliE2eMoney } from '../support/cli-e2e-money';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const QUESTIONS = 8;
const DEPOSIT = 1_000_000n;
const MAX_TOKENS = 16;

for (const market of ['its own sellers', 'any seller'] as const)
  void test(
    `gyblos buyer, ${market}: with all the money in the open channel of a dearer seller, every question is answered there and no new deposit is asked for`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
    async (t) => {
      const host = await cliE2eHost();
      try {
        const { HIGH, LOW } = CLI_E2E_PRICES;
        const dear = await host.seller(CLI_E2E_OFFERS.PAID, HIGH);
        const cheap = await host.seller(CLI_E2E_OFFERS.PAID, LOW);
        const buyer = await host.buyer(
          [dear, cheap],
          (config) => {
            Object.assign(config.request, {
              priceCeilings: CHAT_ROOMY_CEILINGS,
            });
            if (market === 'any seller') cliE2eAnySeller(host)(config);
          },
          { usdcAtomic: DEPOSIT, desktopChosenPrices: true },
        );
        for (const seller of [dear, cheap]) await cliE2eListed(host, seller);
        await buyer.start();
        const headers = {
          authorization: `${PAID_BUYER.authScheme} ${await buyer.token()}`,
          'content-type': 'application/json',
        };
        const ask = async (path: string, extra: object, more: object = {}) => {
          const response = await fetch(buyer.url + path, {
            method: 'POST',
            signal: AbortSignal.timeout(CLI_E2E.caseMs),
            headers: { ...headers, ...more },
            body: JSON.stringify({
              ...extra,
              model: CLI_E2E_MODEL,
              messages: [{ role: 'user', content: 'synthetic question' }],
              max_tokens: MAX_TOKENS,
            }),
          });
          const { error }: { error?: { code?: string } } =
            await response.json();
          return [response.status, error?.code];
        };
        const status = await fetch(buyer.url + BUYER_API.STATUS_PATH, {
          headers,
        });
        const { policyId }: { policyId: string } = await status.json();
        assert.deepEqual(
          await ask(
            BUYER_API.CHANNEL_CHAT_PATH,
            { [BUYER_API.SELLER_CHOICE_FIELD]: sellerChoice(dear, HIGH) },
            { 'if-match': `"${policyId}"` },
          ),
          [200, undefined],
        );
        const first = await cliE2eMoney(host, buyer);
        const deposits = host.chain.sent().length;
        const replies = [];
        for (let index = 0; index < QUESTIONS; index++)
          replies.push(await ask(ROUTES.inference, {}));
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
          funded: DEPOSIT,
          charged: first.used * BigInt(QUESTIONS + 1),
        });
        assert.deepEqual(host.chain.errors(), []);
        assert.equal(host.externalBlocked(), false);
      } finally {
        await host.close();
      }
    },
  );
