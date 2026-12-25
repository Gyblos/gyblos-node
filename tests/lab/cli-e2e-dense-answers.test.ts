import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PAID_BUYER } from '@gyblos/buyer/constants';
import { ROUTES } from '@gyblos/config';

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
import type { Buyer } from '../support/cli-e2e-stop';
import {
  chunk,
  contractCompletion,
  DONE,
  HEADERS,
  sse,
  usage,
} from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const MAX_TOKENS = 4096;
const DENSE_KINDS = ['csv nums', 'svg file', 'hex', 'base64'];
const INFLATED = 3;
const TO_STOP = 3;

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
  const { error }: { error?: Record<string, unknown> } = await response.json();
  return {
    status: response.status,
    error,
    ms: Math.round(performance.now() - started),
  };
}

for (const inflates of [false, true])
  void test(
    inflates
      ? 'the only seller keeps answering after dense answers, and is stopped after three inflated bills'
      : 'the only seller keeps answering when its provider inflates three counts',
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: 2 * CLI_E2E.caseMs },
    async (t) => {
      const host = await cliE2eHost(
        inflates ? { [CLI_E2E_ENV.inflatedBill]: '1' } : {},
      );
      try {
        let answer: { text: string; tokens: number } | undefined;
        const seller = await host.seller(
          CLI_E2E_OFFERS.PAID,
          CLI_E2E_PRICES.LOW,
          undefined,
          (response) => {
            if (!answer) return contractCompletion('ok')(response);
            response.writeHead(200, {
              ...HEADERS,
              'content-type': 'text/event-stream',
            });
            response.end(
              chunk(answer.text) +
                sse({
                  choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
                }) +
                usage(20, answer.tokens) +
                DONE,
            );
          },
        );
        const buyer = await host.buyer([seller], (config) => {
          Object.assign(config.request, {
            priceCeilings: CHAT_ROOMY_CEILINGS,
            maxTokens: MAX_TOKENS,
          });
        });
        const funded = await buyer.balance();
        await buyer.start();

        const times: string[] = [];
        const dense = answers.filter(({ kind }) => DENSE_KINDS.includes(kind));
        assert.equal(dense.length, DENSE_KINDS.length);
        for (const { kind, text, tokens } of dense) {
          answer = { text, tokens: tokens.qwen };
          const reply = await ask(buyer, `write ${kind}`);
          assert.equal(reply.status, 200, `${kind} ${JSON.stringify(reply)}`);
          times.push(`${kind} ${reply.ms} ms`);
        }

        const prose = answers.find(({ kind }) => kind === 'prose en');
        assert.ok(prose);
        answer = {
          text: prose.text,
          tokens: Math.ceil(prose.tokens.qwen * INFLATED),
        };
        for (let count = 1; count <= TO_STOP; count++) {
          const reply = await ask(buyer, `inflated ${count}`);
          assert.equal(reply.status, 200, `${count} ${JSON.stringify(reply)}`);
          times.push(`inflated ${count} ${reply.ms} ms`);
        }
        const answered = seller.generations();
        const { used } = await cliE2eMoney(host, buyer);
        if (!inflates) {
          const next = await ask(buyer, 'after the counts');
          assert.equal(next.status, 200, JSON.stringify(next));
          return;
        }
        const refused = await ask(buyer, 'after the stop');
        t.diagnostic(
          [...times, `stopped ${refused.ms} ms`, refused.error?.message].join(
            '; ',
          ),
        );
        assert.equal(refused.status, 503, JSON.stringify(refused));
        assert.equal(refused.error?.gyblos_never_sent, true);
        assert.equal(seller.generations(), answered);
        assert.equal(answered, dense.length + TO_STOP);
        assertCliE2eMoney(await cliE2eMoney(host, buyer), {
          funded,
          charged: used,
        });
        assert.deepEqual(host.chain.errors(), []);
      } finally {
        await host.close();
      }
    },
  );
