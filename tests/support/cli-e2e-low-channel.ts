import assert from 'node:assert/strict';

import { PAID_BUYER } from '@gyblos/buyer/constants';
import { ROUTES } from '@gyblos/config';

import answers from '../fixtures/dense-answers.json' with { type: 'json' };
import { CHAT_ROOMY_CEILINGS } from './cli-e2e-chat';
import { CLI_E2E } from './cli-e2e-constants';
import {
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from './cli-e2e-host';
import { cliE2eSlow } from './cli-e2e-slow';
import { chunk, DONE, finish, usage } from './fake-openai';

export const LOW_CHANNEL_DEPOSIT = 300_000n;
export const LOW_CHANNEL_FUNDED = 2_000_000n;
const MAX_TOKENS = 1024;

type Host = Awaited<ReturnType<typeof cliE2eHost>>;
type Buyer = Awaited<ReturnType<Host['buyer']>>;

export async function askLong(buyer: Buyer, content: string) {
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

export async function lowChannel(host: Host, recharge: () => Promise<void>) {
  const prose = answers.find(({ kind }) => kind === 'prose en');
  assert.ok(prose);
  const seller = await host.seller(
    CLI_E2E_OFFERS.PAID,
    CLI_E2E_PRICES.HIGH,
    undefined,
    (response) =>
      void response
        .writeHead(200, { 'content-type': 'text/event-stream' })
        .end(
          chunk(prose.text) + finish() + usage(20, prose.tokens.qwen) + DONE,
        ),
  );
  const buyer = await host.buyer(
    [seller],
    (config) => {
      Object.assign(config.request, {
        priceCeilings: CHAT_ROOMY_CEILINGS,
        maxTokens: MAX_TOKENS,
        maxAtomic: '290000',
      });
      config.session = {
        ...config.session!,
        depositAtomic: String(LOW_CHANNEL_DEPOSIT),
      };
    },
    { usdcAtomic: LOW_CHANNEL_FUNDED },
  );
  let sends = 0;
  host.chain.beforeSend(async () => {
    if (++sends === 2) await recharge();
  });
  await buyer.start();
  assert.deepEqual(await askLong(buyer, 'one'), [200, undefined]);
  cliE2eSlow(host);
  assert.deepEqual(await askLong(buyer, 'two'), [200, undefined]);
  return { seller, buyer, sends: () => sends };
}
