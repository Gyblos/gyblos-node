import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { PAID_BUYER } from '@gyblos/buyer/constants';
import { ROUTES } from '@gyblos/config';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';

import { CHAT_ROOMY_CEILINGS } from '../support/cli-e2e-chat';
import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eRun } from '../support/cli-e2e-process';
import { cliE2eSellerConfig } from '../support/cli-e2e-setup';
import { contractCompletion } from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';
import { TOKEN_SAMPLES } from '../support/token-samples';

const ANSWER_MS = 1000;
const ROUNDS = 2;
const LONGEST = 32_000;
const CONTEXT_TOKENS = 262_144;
const LONG_BYTES = 900_000;
const DEAR = { input: '10', output: '40' };

interface Case {
  title: string;
  wallet: bigint;
  price: { input: string; output: string };
  atOnce: number;
  apartMs?: number;
  asks?: true;
  keyLimit?: string;
  long?: true;
}

const CASES: Case[] = [
  {
    title: 'two at once on a dear model with a full wallet',
    wallet: 10_000_000n,
    price: DEAR,
    atOnce: 2,
  },
  {
    title: 'two at once on a dear model with the whole wallet in the channel',
    wallet: 1_000_000n,
    price: DEAR,
    atOnce: 2,
  },
  {
    title: 'three at once on a cheap model with a small wallet',
    wallet: 60_000n,
    price: CLI_E2E_PRICES.LOW,
    atOnce: 3,
  },
  {
    title: 'two at once when a new channel needs a yes',
    wallet: 10_000_000n,
    price: DEAR,
    atOnce: 2,
    asks: true,
  },
  {
    title: 'a question that arrives during a long answer',
    wallet: 1_000_000n,
    price: DEAR,
    atOnce: 2,
    apartMs: 500,
  },
  {
    title: 'two at once with a key whose limit is short',
    wallet: 10_000_000n,
    price: DEAR,
    atOnce: 2,
    apartMs: 500,
    keyLimit: '0.4',
  },
  {
    title: 'two at once with 900 KB of conversation each',
    wallet: 1_000_000n,
    price: { input: '1', output: '20' },
    atOnce: 2,
    long: true,
  },
];

const conversation = (bytes: number) =>
  TOKEN_SAMPLES.code.repeat(Math.ceil(bytes / TOKEN_SAMPLES.code.length));

async function prepared({ price, wallet, asks, keyLimit, long }: Case) {
  const host = await cliE2eHost();
  const seller = await host.seller(
    CLI_E2E_OFFERS.PAID,
    price,
    undefined,
    (response) =>
      void delay(ANSWER_MS).then(() => contractCompletion('ok')(response)),
    {
      config: (index, engine) =>
        cliE2eSellerConfig(
          SOLANA_NETWORKS.MAINNET,
          index,
          engine,
          CLI_E2E_OFFERS.PAID,
          price,
        ).replace(/context_tokens = \d+/, `context_tokens = ${CONTEXT_TOKENS}`),
    },
  );
  const buyer = await host.buyer(
    [seller],
    (config) => {
      Object.assign(config.request, {
        priceCeilings: CHAT_ROOMY_CEILINGS,
        maxTokens: BATCH_CHANNEL.standardOutputTokens,
        maxAtomic: '10000000',
      });
      if (!asks || !config.session) return;
      Object.assign(config.session, { whenExhausted: 'ask' });
      delete config.session.renewalBudgetAtomic;
    },
    { usdcAtomic: wallet },
  );
  await buyer.start();
  const secret = async () => {
    if (!keyLimit) return buyer.token();
    const made = await cliE2eRun(
      ['buyer', 'keys', 'create', 'agent', '--limit', keyLimit, '--json'],
      { cwd: buyer.home.root, env: buyer.env },
    );
    return (JSON.parse(made.stdout) as { data: { secret: string } }).data
      .secret;
  };
  const authorization = `${PAID_BUYER.authScheme} ${await secret()}`;
  const history = long ? conversation(LONG_BYTES) : '';
  const ask = async (question: string) => {
    const content = `${question}\n${history}`;
    const response = await fetch(buyer.url + ROUTES.inference, {
      method: 'POST',
      headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: CLI_E2E_MODEL,
        messages: [{ role: 'user', content }],
        max_tokens: LONGEST,
      }),
    });
    const body = await response.text();
    return response.ok ? 'answered' : body;
  };
  return { host, seller, buyer, ask };
}

for (const example of CASES)
  void test(
    `every question is answered from one channel: ${example.title}`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.hostMs },
    async (t) => {
      const { host, seller, buyer, ask } = await prepared(example);
      try {
        const sent = host.chain.sent().length;
        const outcomes: string[] = [];
        for (let round = 0; round < ROUNDS; round++)
          outcomes.push(
            ...(await Promise.all(
              Array.from({ length: example.atOnce }, async (_, place) => {
                await delay(place * (example.apartMs ?? 0));
                return ask(`round ${round} question ${place}`);
              }),
            )),
          );
        const lengths = seller.engine.seen
          .filter(({ body }) => body.includes('"round '))
          .map(
            ({ body }) =>
              (JSON.parse(body) as { max_tokens: number }).max_tokens,
          );
        t.diagnostic(`answer lengths asked: ${lengths.join(', ')}`);
        assert.deepEqual(
          outcomes,
          outcomes.map(() => 'answered'),
        );
        assert.equal(host.chain.sent().length, sent + 1);
        assert.equal((await buyer.pool()).length, 1);
        assert.ok(
          lengths.every((most) => most >= BATCH_CHANNEL.standardOutputTokens),
        );
      } finally {
        await host.close();
      }
    },
  );
