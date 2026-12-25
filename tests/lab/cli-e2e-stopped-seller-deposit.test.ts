import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PAID_BUYER } from '@gyblos/buyer/constants';
import { ROUTES } from '@gyblos/config';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';

import answers from '../fixtures/dense-answers.json' with { type: 'json' };
import { CHAT_ROOMY_CEILINGS } from '../support/cli-e2e-chat';
import { CLI_E2E, CLI_E2E_ENV } from '../support/cli-e2e-constants';
import {
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { assertCliE2eMoney, cliE2eMoney } from '../support/cli-e2e-money';
import { CLI_E2E_SLOW, cliE2eSlow } from '../support/cli-e2e-slow';
import type { Buyer } from '../support/cli-e2e-stop';
import {
  chunk,
  DONE,
  HEADERS,
  sse,
  usage,
  type Completion,
} from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const { deposit } = CLI_E2E_SLOW;
const MAX_TOKENS = 4096;
const TO_STOP = 3;
const OVERCOUNT = 3;
const HONEST = 1;
const AT_ONCE = 4;

async function ask(buyer: Buyer, content: string) {
  const started = performance.now();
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
  const { error }: { error?: { code: string } } = await response.json();
  const ms = Math.round(performance.now() - started);
  return { status: response.status, code: error?.code, ms };
}

async function stoppedSeller(full = false) {
  const host = await cliE2eHost({
    [CLI_E2E_ENV.inflatedBill]: '1',
    ...(full ? { [CLI_E2E_ENV.channelRequests]: String(TO_STOP) } : {}),
  });
  const prose = answers.find(({ kind }) => kind === 'prose en');
  assert.ok(prose);
  let factor = OVERCOUNT;
  const written: Completion = (response) => {
    const output = Math.ceil(prose.tokens.qwen * factor);
    response.writeHead(200, {
      ...HEADERS,
      'content-type': 'text/event-stream',
    });
    response.end(
      chunk(prose.text) +
        sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) +
        usage(20, output) +
        DONE,
    );
  };
  const { LOW } = CLI_E2E_PRICES;
  const seller = () =>
    host.seller(CLI_E2E_OFFERS.PAID, LOW, undefined, written);
  const sellers = [await seller(), await seller()];
  const buyer = await host.buyer(
    sellers,
    (config) => {
      Object.assign(config.request, {
        priceCeilings: CHAT_ROOMY_CEILINGS,
        maxTokens: MAX_TOKENS,
      });
      config.session = {
        ...config.session!,
        depositAtomic: String(deposit),
      };
    },
    { usdcAtomic: deposit },
  );
  await buyer.start();
  for (let count = 0; count < TO_STOP; count++)
    assert.equal((await ask(buyer, 'synthetic question')).status, 200);
  factor = HONEST;
  const stopped = sellers.find((entry) => entry.generations() > 0);
  const other = sellers.find((entry) => entry !== stopped);
  assert.ok(stopped && other);
  assert.equal(stopped.generations(), TO_STOP);
  assert.equal(await buyer.balance(), 0n);
  cliE2eSlow(host);
  return { host, buyer, stopped, other };
}

for (const full of [false, true])
  void test(
    `on a slow chain, the deposit held by a stopped seller${full ? ' whose channel is full' : ''} comes back and pays for the next question with another seller`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: 2 * CLI_E2E.caseMs },
    async (t) => {
      const { host, buyer, stopped, other } = await stoppedSeller(full);
      try {
        const first = await ask(buyer, 'synthetic question for another seller');
        const second = await ask(buyer, 'synthetic question on that channel');
        t.diagnostic(JSON.stringify({ first, second }));
        assert.deepEqual([first.status, second.status], [200, 200]);
        assert.deepEqual(
          [stopped.generations(), other.generations()],
          [TO_STOP, 2],
        );
        const money = await cliE2eMoney(host, buyer);
        const row = (nodeId: string) =>
          money.rows.find(({ sellerNodeId }) => sellerNodeId === nodeId);
        const closed = row(stopped.role.nodeId);
        const open = row(other.role.nodeId);
        assert.ok(closed && open);
        const charged = BigInt(closed.usedAtomic);
        assert.ok(charged > 0n);
        assert.deepEqual(
          [closed.state, closed.returnsAtomic, open.state],
          ['closed', String(deposit - charged), 'open'],
        );
        assert.equal(open.depositAtomic, String(deposit - charged));
        assertCliE2eMoney(money, {
          funded: deposit,
          charged: charged + BigInt(open.usedAtomic),
          settled: charged,
        });
        assert.deepEqual(host.chain.errors(), []);
        assert.equal(host.externalBlocked(), false);
      } finally {
        await host.close();
      }
    },
  );

void test(
  'a stopped seller that is gone keeps its deposit until the channel ends: four questions at once share one wait, say so and send nothing',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: 2 * CLI_E2E.caseMs },
  async (t) => {
    const { host, buyer, stopped, other } = await stoppedSeller();
    try {
      await stopped.current().stop('SIGKILL');
      const sent = host.chain.sent().length;
      const replies = await Promise.all(
        Array.from({ length: AT_ONCE }, (_, index) =>
          ask(buyer, `synthetic question ${index} for another seller`),
        ),
      );
      t.diagnostic(JSON.stringify(replies));
      for (const { status, code } of replies)
        assert.deepEqual(
          [status, code],
          [429, PAID_BUYER_CODES.BALANCE_FREEING],
        );
      const waits = replies.map(({ ms }) => ms);
      assert.ok(Math.max(...waits) < 2 * Math.min(...waits));
      assert.equal(other.generations(), 0);
      assert.equal(host.chain.sent().length, sent);
      const money = await cliE2eMoney(host, buyer);
      assertCliE2eMoney(money, { funded: deposit, charged: money.used });
      assert.deepEqual(host.chain.errors(), []);
    } finally {
      await host.close();
    }
  },
);
