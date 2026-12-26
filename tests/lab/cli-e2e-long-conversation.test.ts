import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CHAT_ROUTES, PAID_BUYER } from '@gyblos/buyer/constants';
import { ROUTES } from '@gyblos/config';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  cliE2eHost,
} from '../support/cli-e2e-host';
import {
  CLI_E2E_CONTEXT_TOKENS,
  cliE2eSellerConfig,
} from '../support/cli-e2e-setup';
import { NATIVE_CAPABILITY } from '../support/native-runtime';
import { TOKEN_SAMPLES } from '../support/token-samples';

const CONTEXT = 262_144;
const CARRIED_CONTEXT = 209_715;
const PRICE = { input: '0.5', output: '2' };
const TURNS = 160;
const LINES = TOKEN_SAMPLES.code.repeat(8);

function agentTurns() {
  const messages: object[] = [
    { role: FREE_CHAT_ROLES.USER, content: 'fix the build' },
  ];
  for (let turn = 0; turn < TURNS; turn++) {
    const id = `call_${turn}`;
    messages.push(
      {
        role: FREE_CHAT_ROLES.ASSISTANT,
        content: null,
        tool_calls: [
          {
            id,
            type: 'function',
            function: { name: 'read', arguments: `{"file":"${turn}.ts"}` },
          },
        ],
      },
      { role: 'tool', tool_call_id: id, content: `${turn}\n${LINES}` },
    );
  }
  return messages;
}

void test(
  'an agent conversation of 900 KB is answered and paid through one channel',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.hostMs },
  async (t) => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        PRICE,
        undefined,
        undefined,
        {
          config: (indexUrl, engineUrl) =>
            cliE2eSellerConfig(
              'mainnet',
              indexUrl,
              engineUrl,
              CLI_E2E_OFFERS.PAID,
              PRICE,
              {},
            ).replace(String(CLI_E2E_CONTEXT_TOKENS), String(CONTEXT)),
        },
      );
      const buyer = await host.buyer([seller]);
      await buyer.start();
      const headers = {
        authorization: `${PAID_BUYER.authScheme} ${await buyer.token()}`,
        'content-type': 'application/json',
      };
      const models: unknown = await (
        await fetch(buyer.url + CHAT_ROUTES.models, { headers })
      ).json();
      assert.match(
        JSON.stringify(models),
        new RegExp(`"context_length":${CARRIED_CONTEXT}\\b`),
      );
      const messages = agentTurns();
      const sent = host.chain.sent().length;
      for (let question = 0; question < 2; question++) {
        const started = performance.now();
        const response = await fetch(buyer.url + ROUTES.inference, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: CLI_E2E_MODEL,
            max_tokens: 1000,
            tools: [
              {
                type: 'function',
                function: {
                  name: 'read',
                  parameters: {
                    type: 'object',
                    properties: { file: { type: 'string' } },
                  },
                },
              },
            ],
            messages,
          }),
        });
        const reply = await response.text();
        t.diagnostic(`${Math.round(performance.now() - started)} ms`);
        assert.equal(response.status, 200, reply.slice(0, 500));
      }
      const received = seller.engine.seen.at(-1)!.body;
      assert.ok(received.length > 900_000);
      assert.ok(received.includes(JSON.stringify(LINES).slice(1, -1)));
      assert.equal(host.chain.sent().length, sent + 1);
      assert.equal((await buyer.pool()).length, 1);
    } finally {
      await host.close();
    }
  },
);
