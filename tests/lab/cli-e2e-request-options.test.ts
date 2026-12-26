import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SOLANA_NETWORKS } from '@gyblos/config/network';

import { cliE2eApiKey } from '../support/cli-e2e-ask';
import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eSellerConfig } from '../support/cli-e2e-setup';
import {
  contractCompletion,
  DONE,
  finish,
  HEADERS,
  startFakeOpenAi,
  chunk as text,
  usage,
} from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';
import { LIMA, openAiCall, UTC } from '../support/two-call-stream';

const JSON_ANSWER = '{"answer":"done"}';
const SCHEMA = {
  type: 'object',
  properties: { answer: { type: 'string' } },
  required: ['answer'],
  additionalProperties: false,
};
const TOOL = {
  name: 'get_time',
  parameters: { type: 'object', properties: { zone: { type: 'string' } } },
};
const NOT_ASKED = [
  'temperature',
  'top_p',
  'seed',
  'response_format',
  'parallel_tool_calls',
];
type Body = Record<string, unknown>;

async function optionEngine() {
  const engine = await startFakeOpenAi((response) => {
    const body: Body = JSON.parse(engine.seen.at(-1)!.body);
    if (!body.response_format && !body.tools)
      return contractCompletion('ok')(response);
    response.writeHead(200, {
      ...HEADERS,
      'content-type': 'text/event-stream',
    });
    response.end(
      (body.tools
        ? openAiCall(0, 'a', UTC) + openAiCall(1, 'b', LIMA)
        : text(JSON_ANSWER)) +
        finish(body.tools ? 'tool_calls' : 'stop') +
        usage(40, 12) +
        DONE,
    );
  });
  return engine;
}

void test(
  'gyblos buyer start: request options reach the engine of a seller that lists them, and one that nobody lists costs nothing',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const engine = await optionEngine();
      const seller = await host.seller(
        undefined,
        undefined,
        undefined,
        undefined,
        {
          engine,
          config: (indexUrl, engineUrl) =>
            cliE2eSellerConfig(
              SOLANA_NETWORKS.MAINNET,
              indexUrl,
              engineUrl,
              CLI_E2E_OFFERS.PAID,
              CLI_E2E_PRICES.LOW,
            ).replace(
              '[[offers]]',
              '[[offers]]\noptions = ["temperature", "seed", "json_schema"]',
            ),
        },
      );
      const buyer = await host.buyer([seller]);
      await buyer.start();
      const key = await cliE2eApiKey(buyer, '1000000');
      const ask = async (path: string, marker: string, body: Body) => {
        const response = await fetch(buyer.url + path, {
          method: 'POST',
          signal: AbortSignal.timeout(CLI_E2E.stepMs),
          headers: {
            authorization: `Bearer ${key.secret}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ model: CLI_E2E_MODEL, ...body }),
        });
        const answer = await response.text();
        const [sent] = engine.seen
          .filter((seen) => seen.body.includes(marker))
          .map((seen): Body => JSON.parse(seen.body));
        const listed = await key.listed();
        assert.equal(listed?.reservedAtomic, '0');
        return {
          status: response.status,
          answer,
          sent,
          spent: BigInt(listed.spentAtomic),
        };
      };
      const said = (content: string) => ({
        messages: [{ role: 'user', content }],
        max_tokens: 64,
      });
      const chat = '/v1/chat/completions';

      const plain = await ask(chat, 'plain question', said('plain question'));
      assert.equal(plain.status, 200, plain.answer);
      for (const name of NOT_ASKED)
        assert.equal(Object.hasOwn(plain.sent!, name), false, name);

      const json = await ask(chat, 'json question', {
        ...said('json question'),
        temperature: 0.3,
        seed: 7,
        response_format: {
          type: 'json_schema',
          json_schema: { name: 'answer', schema: SCHEMA },
        },
      });
      assert.equal(json.status, 200, json.answer);
      assert.equal(
        JSON.parse(json.answer).choices[0].message.content,
        JSON_ANSWER,
      );
      assert.deepEqual([json.sent?.temperature, json.sent?.seed], [0.3, 7]);
      assert.deepEqual(json.sent?.response_format, {
        type: 'json_schema',
        json_schema: { name: 'answer', schema: SCHEMA },
      });
      assert.ok(json.spent > plain.spent);

      const message = await ask('/v1/messages', 'message question', {
        ...said('message question'),
        temperature: 0.4,
        top_p: 0.5,
      });
      assert.equal(message.status, 200, message.answer);
      assert.equal(message.sent?.temperature, 0.4);
      assert.equal(Object.hasOwn(message.sent!, 'top_p'), false);

      const tools = await ask(chat, 'tool question', {
        ...said('tool question'),
        tools: [{ type: 'function', function: TOOL }],
        parallel_tool_calls: false,
      });
      assert.equal(tools.status, 200, tools.answer);
      const [choice] = JSON.parse(tools.answer).choices;
      assert.deepEqual(
        choice.message.tool_calls.map(
          (call: { function: unknown }) => call.function,
        ),
        [{ name: TOOL.name, arguments: UTC }],
      );
      assert.ok(tools.spent > message.spent);

      const refused = await ask('/v1/responses', 'refused question', {
        input: 'refused question',
        top_p: 0.5,
      });
      assert.equal(refused.status, 503, refused.answer);
      assert.match(refused.answer, /applies temperature or top_p/);
      assert.equal(refused.sent, undefined);
      assert.equal(refused.spent, tools.spent);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
