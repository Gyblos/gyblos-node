import assert from 'node:assert/strict';
import type { ServerResponse } from 'node:http';
import { test } from 'node:test';

import { PAID_BUYER } from '@gyblos/buyer/constants';
import { ROUTES } from '@gyblos/config';

import { CHAT_ROOMY_CEILINGS, chatQuestions } from '../support/cli-e2e-chat';
import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
  type CliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eStart } from '../support/cli-e2e-process';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { CONTRACT_TEXT } from '../support/engine-contract';
import { chunk, contractCompletion, HEADERS } from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const ANSWER = CONTRACT_TEXT.join('');
const PARTIAL = 'partial answer';

function engineThatStalls() {
  let stalling = false;
  let closed = 0;
  return {
    stall: (value: boolean) => {
      stalling = value;
    },
    closed: () => closed,
    completion: (response: ServerResponse) => {
      if (!stalling) {
        contractCompletion('ok')(response);
        return;
      }
      response.writeHead(200, {
        ...HEADERS,
        'content-type': 'text/event-stream',
      });
      response.write(chunk(PARTIAL));
      response.on('close', () => {
        closed++;
      });
    },
  };
}

type Buyer = Awaited<ReturnType<CliE2eHost['buyer']>>;

async function startReading(buyer: Buyer, signal: AbortSignal) {
  const response = await fetch(buyer.url + ROUTES.inference, {
    method: 'POST',
    signal,
    headers: {
      authorization: `${PAID_BUYER.authScheme} ${await buyer.token()}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: CLI_E2E_MODEL,
      messages: [{ role: 'user', content: 'stopped' }],
      max_tokens: 16,
      stream: true,
    }),
  });
  assert.equal(response.status, 200);
  await response.body!.getReader().read();
}

void test(
  'a paid question asked after a program stopped reading an answer is answered',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    const engine = engineThatStalls();
    try {
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.LOW,
        undefined,
        engine.completion,
      );
      const buyer = await host.buyer([seller]);
      await buyer.start();
      assert.equal((await buyer.ask('before')).content, ANSWER);
      engine.stall(true);
      const stop = new AbortController();
      await startReading(buyer, stop.signal);
      stop.abort();
      await cliE2eUntil(
        async () => engine.closed() === 1 || undefined,
        () => undefined,
        'the stopped answer',
      );
      engine.stall(false);
      const after = await buyer.ask('after');
      assert.deepEqual(
        [after.status, after.error, after.content],
        [200, undefined, ANSWER],
      );
      assert.equal((await buyer.pool()).length, 1);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a paid question asked in a new chat after Ctrl+C during an answer is answered',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    const engine = engineThatStalls();
    try {
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.LOW,
        undefined,
        engine.completion,
      );
      const buyer = await host.buyer([seller], (config) => {
        Object.assign(config.request, CHAT_ROOMY_CEILINGS);
      });
      engine.stall(true);
      const chat = cliE2eStart(['buyer', 'chat'], {
        cwd: buyer.home.root,
        env: buyer.env,
        answers: ['stopped'],
      });
      try {
        await cliE2eUntil(
          async () => chat.stdout().includes(PARTIAL) || undefined,
          () => chat.finished()?.stderr,
          'the answer to start',
        );
      } finally {
        await chat.stop();
      }
      engine.stall(false);
      const again = await buyer.run(['buyer', 'chat'], chatQuestions('after'));
      assert.equal(again.code, 0, again.stderr);
      assert.ok(again.stdout.includes(ANSWER), again.stdout + again.stderr);
      assert.equal((await buyer.pool()).length, 1);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a paid question asked after the buyer and then the seller died during an answer is answered',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    const engine = engineThatStalls();
    try {
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.LOW,
        undefined,
        engine.completion,
      );
      const buyer = await host.buyer([seller]);
      await buyer.start();
      assert.equal((await buyer.ask('before')).content, ANSWER);
      const sent = host.chain.sent().length;
      engine.stall(true);
      await startReading(buyer, AbortSignal.timeout(CLI_E2E.stepMs));
      await buyer.current().stop('SIGKILL');
      await seller.current().stop('SIGKILL');
      engine.stall(false);
      await seller.start();
      await buyer.start();
      const after = await buyer.ask('after');
      assert.deepEqual(
        [after.status, after.error, after.content],
        [200, undefined, ANSWER],
      );
      assert.equal((await buyer.pool()).length, 1);
      assert.equal(host.chain.sent().length, sent);
    } finally {
      await host.close();
    }
  },
);
