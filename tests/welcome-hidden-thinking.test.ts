import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import { DECLARED_METER } from '@gyblos/node/free-meter';

import * as openai from './support/fake-openai';
import { BUDGET, remaining } from './support/free-credits-usage-helpers';
import { welcomeFixture } from './support/welcome-spending';

const ANSWER = 'The file is ready. ';
const VISIBLE = 4;
const INPUT_TOKENS = 5;
const MAX_TOKENS = 100;
const HIDDEN = 90;
const DELIVERIES = ['streamed', 'complete', 'cut'] as const;

const TOOL = {
  name: 'write_file',
  parameters: '{"type":"object","properties":{"text":{"type":"string"}}}',
};

interface Reported {
  completion_tokens: number;
  completion_tokens_details?: { reasoning_tokens: number };
}

async function spend(
  delivery: (typeof DELIVERIES)[number],
  reported: Reported,
  { thought = 'private plan ', call }: { thought?: string; call?: string } = {},
) {
  const f = await welcomeFixture();
  const { live, request, peer, credit, diagnostics } = f;
  live.meter = DECLARED_METER;
  live.engine = createOpenAiEngine(
    {
      base: 'http://127.0.0.1:9999/v1',
      model: live.model.name,
      contextTokens: live.model.contextTokens,
      recountable: false,
    },
    async () =>
      new Response(
        [
          {
            choices: [{ delta: { content: null, reasoning_content: thought } }],
          },
          {
            choices: [
              {
                delta: {
                  content: ANSWER,
                  ...(call
                    ? {
                        tool_calls: [
                          {
                            index: 0,
                            id: 'a',
                            function: { name: TOOL.name, arguments: call },
                          },
                        ],
                      }
                    : {}),
                },
                finish_reason: call ? 'tool_calls' : 'stop',
              },
            ],
            usage: { prompt_tokens: INPUT_TOKENS, ...reported },
          },
        ]
          .map(openai.sse)
          .join('') + openai.DONE,
        { headers: { 'content-type': 'text/event-stream' } },
      ),
  );
  const { signal } = new AbortController();
  const body = {
    ...request,
    input: {
      ...request.input,
      maxTokens: MAX_TOKENS,
      ...(call ? { tools: [TOOL] } : {}),
    },
  };
  const service = f.serve();
  const response =
    delivery === 'complete'
      ? await service.respond(body, peer, signal)
      : await service.stream(body, peer, signal, async () => {
          if (delivery === 'cut') throw new Error('disconnected');
        });
  assert.equal(Boolean(response.error), delivery === 'cut');
  assert.equal(credit.dump('credit_reservations')[0]?.state, 'reported');
  assert.doesNotMatch(JSON.stringify([response, diagnostics]), /private/u);
  return { spent: BUDGET - remaining(credit), result: response.result };
}

for (const delivery of DELIVERIES) {
  void test(`a ${delivery} credit answer spends the same with and without reported hidden reasoning`, async () => {
    const plain = await spend(
      delivery,
      { completion_tokens: VISIBLE },
      { thought: '' },
    );
    const hidden = await spend(delivery, {
      completion_tokens: VISIBLE + HIDDEN,
      completion_tokens_details: { reasoning_tokens: HIDDEN },
    });
    assert.ok(plain.spent > 0);
    assert.deepEqual(hidden, plain);
  });

  void test(`a ${delivery} credit answer spends at most what its text holds when hidden reasoning is not reported`, async () => {
    const some = await spend(delivery, { completion_tokens: 90 });
    const more = await spend(delivery, { completion_tokens: 99 });
    const plain = await spend(
      delivery,
      { completion_tokens: 60 },
      { thought: '' },
    );
    assert.deepEqual(more, some);
    assert.ok(some.spent > plain.spent);
    assert.ok(some.spent < 2 * plain.spent);
  });
}

for (const delivery of ['streamed', 'complete'] as const)
  void test(`a ${delivery} credit answer spends the whole count of the tool call it delivers`, async () => {
    const call = JSON.stringify({ text: 'one two three four '.repeat(20) });
    const { spent, result } = await spend(
      delivery,
      { completion_tokens: 95 },
      { thought: '', call },
    );
    assert.equal(result?.toolCalls?.[0]?.arguments, call);
    assert.equal(result.usage.outputTokens, 95);
    const text = await spend(
      delivery,
      { completion_tokens: VISIBLE },
      { thought: '' },
    );
    assert.ok(spent > text.spent + 91);
  });
