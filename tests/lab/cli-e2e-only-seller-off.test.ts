import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PAID_BUYER } from '@gyblos/buyer/constants';
import { ROUTES } from '@gyblos/config';
import { MODEL_IDS } from '@gyblos/protocol/constants';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import {
  cliE2eAnySeller,
  cliE2eIsListed,
  cliE2eListed,
} from '../support/cli-e2e-listed';
import { cliE2eMoney } from '../support/cli-e2e-money';
import type { Buyer } from '../support/cli-e2e-stop';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const APPROVED =
  'No seller is offering this model right now; try again later or choose another model.';
const AVAILABLE = 'No seller is available for this model right now.';
const NOT_FOUND = 'FREE_BUYER_MODEL_NOT_FOUND';
const NO_CANDIDATES = 'NO_SELLER_CANDIDATES';
const UNSENT =
  'The request was never sent; nothing was charged. No retry was made.';
const OTHER_MODEL = MODEL_IDS.GEMMA_4_26B;
const WRONG_NAME = 'llama-3.3-70x';
const OPTIONS = {
  skip: NATIVE_CAPABILITY.transportSkip,
  timeout: 2 * CLI_E2E.caseMs,
};

async function ask(buyer: Buyer, label: string, model: string = CLI_E2E_MODEL) {
  const response = await fetch(buyer.url + ROUTES.inference, {
    method: 'POST',
    signal: AbortSignal.timeout(CLI_E2E.stepMs),
    headers: {
      authorization: `${PAID_BUYER.authScheme} ${await buyer.token()}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: label }],
      max_tokens: 16,
    }),
  });
  const body: {
    error?: { message: string; code: string; gyblos_never_sent: boolean };
  } = await response.json();
  return { status: response.status, ...body.error };
}

async function chat(buyer: Buyer) {
  const said = await buyer.run(['buyer', 'chat'], ['hello', '/exit']);
  return (said.stdout + said.stderr).split('You: ').at(-1)!;
}

void test(
  'a model whose only seller is off is said to have no seller, in the API and in chat, and nothing is charged',
  OPTIONS,
  async (t) => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller();
      await cliE2eListed(host, seller);
      const any = cliE2eAnySeller(host);
      const chosenOpen = await host.buyer([seller]);
      const listOpen = await host.buyer([seller], any);
      const listNew = await host.buyer([seller], any);
      const chatList = await host.buyer([seller], any);
      const chatChosen = await host.buyer([seller]);
      for (const buyer of [chosenOpen, listOpen, listNew]) await buyer.start();
      for (const buyer of [chosenOpen, listOpen]) {
        assert.equal((await ask(buyer, 'opens a channel')).status, 200);
        await cliE2eListed(host, seller);
      }
      const everyone = [chosenOpen, listOpen, listNew, chatList, chatChosen];
      const wallets = await Promise.all(everyone.map((one) => one.balance()));
      const sent = host.chain.sent().length;

      assert.equal((await seller.current().stop()).code, 0);
      await cliE2eUntil(
        async () => !(await cliE2eIsListed(host, seller)) || undefined,
        () => undefined,
        'the seller to leave the list',
      );
      const replies = {
        listNew: await ask(listNew, 'from the list, no channel'),
        listOpen: await ask(listOpen, 'from the list, open channel'),
        chosenOpen: await ask(chosenOpen, 'chosen seller, open channel'),
      };
      const shown = {
        list: await chat(chatList),
        chosen: await chat(chatChosen),
      };

      assert.deepEqual(
        await Promise.all(everyone.map((one) => one.balance())),
        wallets,
      );
      assert.equal(host.chain.sent().length, sent);
      assert.equal(seller.generations(), 2);
      for (const buyer of [chosenOpen, listOpen]) {
        const money = await cliE2eMoney(host, buyer);
        t.diagnostic(`charged ${money.used}, deposit ${money.held}`);
        assert.deepEqual([money.used, money.held], [8n, 1_000_000n]);
      }

      for (const reply of Object.values(replies))
        assert.equal(reply.gyblos_never_sent, true);
      assert.deepEqual(
        [
          replies.listOpen.status,
          replies.listOpen.code,
          replies.listOpen.message,
        ],
        [503, NO_CANDIDATES, AVAILABLE],
      );
      assert.deepEqual(
        [replies.chosenOpen.status, replies.chosenOpen.code],
        [503, NO_CANDIDATES],
      );
      assert.equal(
        shown.chosen,
        `\nError: ${NO_CANDIDATES}\n${AVAILABLE}\n${UNSENT}\n`,
      );
      assert.deepEqual(
        [replies.listNew.status, replies.listNew.code, replies.listNew.message],
        [404, NOT_FOUND, APPROVED],
      );
      assert.equal(
        shown.list,
        `\nError: ${NOT_FOUND}\n${APPROVED}\n${UNSENT}\n`,
      );
    } finally {
      await host.close();
    }
  },
);

void test(
  'a wrong model name while other models are listed still gets the list of models',
  OPTIONS,
  async () => {
    const host = await cliE2eHost();
    try {
      const first = await host.seller();
      const second = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.LOW,
        undefined,
        undefined,
        { model: OTHER_MODEL },
      );
      await cliE2eListed(host, first);
      await cliE2eListed(host, second, OTHER_MODEL);
      const buyer = await host.buyer([first], cliE2eAnySeller(host));
      const talker = await host.buyer([first], (config) => {
        cliE2eAnySeller(host)(config);
        config.request.selection = {
          ...config.request.selection,
          modelId: WRONG_NAME,
        };
      });
      const sent = host.chain.sent().length;
      await buyer.start();
      const wrong = await ask(buyer, 'wrong name', WRONG_NAME);
      const shown = await chat(talker);
      assert.deepEqual([wrong.status, wrong.code], [404, NOT_FOUND]);
      assert.equal(wrong.gyblos_never_sent, true);
      const list = `model must be one of: ${[OTHER_MODEL, CLI_E2E_MODEL].join(', ')}`;
      assert.equal(wrong.message, list);
      assert.equal(shown, `\nError: ${NOT_FOUND}\n${list}\n${UNSENT}\n`);
      assert.equal(host.chain.sent().length, sent);
      assert.equal(first.generations() + second.generations(), 0);
    } finally {
      await host.close();
    }
  },
);
