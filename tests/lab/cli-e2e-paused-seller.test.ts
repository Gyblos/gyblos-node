import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PAID_BUYER } from '@gyblos/buyer/constants';
import { ROUTES } from '@gyblos/config';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';
import { BUYER_API } from '@gyblos/protocol/buyer-api';

import answers from '../fixtures/dense-answers.json' with { type: 'json' };
import { CHAT_ROOMY_CEILINGS, chatQuestions } from '../support/cli-e2e-chat';
import { CLI_E2E, CLI_E2E_ENV } from '../support/cli-e2e-constants';
import {
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { assertCliE2eMoney, cliE2eMoney } from '../support/cli-e2e-money';
import type { CliE2ePrice } from '../support/cli-e2e-setup';
import {
  chunk,
  DONE,
  HEADERS,
  sse,
  usage,
  type Completion,
} from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const MAX_TOKENS = 4096;
const FITTING = 1100;
const TO_STOP = 3;
const OVERCOUNT = 3;
const FUNDED = 50_000_000n;
const PAUSED = /Seller paused for (\d+) min: its bills looked too high\./u;

async function overbilledBuyer(
  price: CliE2ePrice = CLI_E2E_PRICES.LOW,
  funded = FUNDED,
) {
  const host = await cliE2eHost({ [CLI_E2E_ENV.inflatedBill]: '1' });
  const prose = answers.find(({ kind }) => kind === 'prose en');
  assert.ok(prose);
  const written: Completion = (response) => {
    response.writeHead(200, {
      ...HEADERS,
      'content-type': 'text/event-stream',
    });
    response.end(
      chunk(prose.text) +
        sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) +
        usage(20, Math.ceil(prose.tokens.qwen * OVERCOUNT)) +
        DONE,
    );
  };
  const seller = await host.seller(
    CLI_E2E_OFFERS.PAID,
    price,
    undefined,
    written,
  );
  const buyer = await host.buyer(
    [seller],
    (config) =>
      void Object.assign(config.request, {
        priceCeilings: CHAT_ROOMY_CEILINGS,
        maxTokens: MAX_TOKENS,
      }),
    { usdcAtomic: funded },
  );
  return { host, seller, buyer };
}

type Buyer = Awaited<ReturnType<typeof overbilledBuyer>>['buyer'];
async function asker(buyer: Buyer) {
  const authorization = `${PAID_BUYER.authScheme} ${await buyer.token()}`;
  return (maxTokens = MAX_TOKENS) =>
    fetch(buyer.url + ROUTES.inference, {
      method: 'POST',
      signal: AbortSignal.timeout(CLI_E2E.caseMs),
      headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: CLI_E2E_MODEL,
        messages: [{ role: 'user', content: 'synthetic question' }],
        max_tokens: maxTokens,
      }),
    });
}

const options = {
  skip: NATIVE_CAPABILITY.transportSkip,
  timeout: 2 * CLI_E2E.caseMs,
};

void test(
  'gyblos buyer: the only seller of the model is paused for its bills; the endpoint says for how long, when to ask again, and charges nothing',
  options,
  async () => {
    const { host, seller, buyer } = await overbilledBuyer();
    try {
      await buyer.start();
      const ask = await asker(buyer);
      for (let count = 0; count < TO_STOP; count++) {
        const answered = await ask();
        assert.equal(answered.status, 200);
        await answered.json();
      }
      const before = await cliE2eMoney(host, buyer);
      const refused = await ask();
      const { error }: { error: Record<string, unknown> } =
        await refused.json();
      assert.equal(refused.status, 503, JSON.stringify(error));
      assert.equal(error.code, PAID_BUYER_CODES.SELLER_STOPPED);
      assert.equal(error[BUYER_API.NEVER_SENT_FIELD], true);
      assert.equal(error[BUYER_API.UNCHARGED_FIELD], true);
      const minutes = Number(PAUSED.exec(String(error.message))?.[1]);
      const seconds = Number(refused.headers.get('retry-after'));
      assert.ok(minutes > 55 && minutes <= 60, String(error.message));
      assert.equal(Math.ceil(seconds / 60), minutes);
      assert.equal(seller.generations(), TO_STOP);
      const after = await cliE2eMoney(host, buyer);
      assert.equal(after.used, before.used);
      assertCliE2eMoney(after, { funded: FUNDED, charged: before.used });
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'gyblos buyer chat: after the third bill that looks too high, the next question says for how long the seller is paused',
  options,
  async () => {
    const { host, seller, buyer } = await overbilledBuyer();
    try {
      const questions = Array.from(
        { length: TO_STOP + 1 },
        (_, index) => `synthetic question ${index}`,
      );
      const chat = await buyer.run(
        ['buyer', 'chat'],
        chatQuestions(...questions),
      );
      const said = `${chat.stdout}\n${chat.stderr}`;
      assert.match(said, PAUSED);
      assert.equal(seller.generations(), TO_STOP);
    } finally {
      await host.close();
    }
  },
);

void test(
  'gyblos buyer: a paused seller whose open channel cannot pay for the question is not said to be back in an hour',
  options,
  async () => {
    const deposit = 1_000_000n;
    const { host, seller, buyer } = await overbilledBuyer(
      { input: '1', output: '290' },
      deposit,
    );
    try {
      await buyer.start();
      const ask = await asker(buyer);
      for (let count = 0; count < TO_STOP; count++) {
        const answered = await ask(FITTING);
        assert.equal(answered.status, 200);
        await answered.json();
      }
      const refused = await ask();
      const said = await refused.text();
      assert.notEqual(refused.status, 200);
      assert.doesNotMatch(said, /paused/u);
      assert.equal(refused.headers.get('retry-after'), null);
      assert.equal(seller.generations(), TO_STOP);
    } finally {
      await host.close();
    }
  },
);
