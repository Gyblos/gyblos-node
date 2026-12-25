import assert from 'node:assert/strict';
import test from 'node:test';

import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import {
  ENGINE_DONE_REASONS,
  REASONING_LEVELS,
  type ReasoningLevel,
} from '@gyblos/protocol/constants';

import { OPERATOR_TOKEN, operatorFetch } from './support/buyer-http-auth';

const { OFF, LOW, MEDIUM, HIGH } = REASONING_LEVELS;
const selection = { modelId: 'synthetic', variant: null, quantization: null };
const messages = [{ role: 'user', content: 'hello' }];
const PATHS = {
  chat: '/v1/chat/completions',
  messages: '/v1/messages',
  responses: '/v1/responses',
} as const;
type Path = (typeof PATHS)[keyof typeof PATHS];

async function routedLevel(
  t: { after(close: () => Promise<void>): void },
  path: Path,
) {
  const levels: (ReasoningLevel | undefined)[] = [];
  const server = await startFreeBuyerHttp(
    async (_input, _signal, _emit, model) => {
      levels.push(model?.reasoning);
      return {
        text: 'answer',
        finishReason: ENGINE_DONE_REASONS.STOP,
        usage: { inputTokens: 2, outputTokens: 3 },
      };
    },
    { selection, maxTokens: 4096 },
    { port: 0, token: OPERATOR_TOKEN },
  );
  t.after(server.close);
  return async (fields: object) => {
    levels.length = 0;
    const response = await operatorFetch(new URL(path, server.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: selection.modelId,
        ...(path === PATHS.responses ? { input: 'hello' } : { messages }),
        ...(path === PATHS.messages && { max_tokens: 4096 }),
        ...fields,
      }),
    });
    await response.text();
    return [response.status, ...levels];
  };
}

const EFFORTS = [
  ['none', OFF],
  ['minimal', LOW],
  ['low', LOW],
  ['medium', MEDIUM],
  ['high', HIGH],
  ['xhigh', HIGH],
  ['max', HIGH],
] as const;
for (const [effort, level] of EFFORTS) {
  void test(`effort ${effort} asks for ${level} in every format`, async (t) => {
    const chat = await routedLevel(t, PATHS.chat);
    assert.deepEqual(await chat({ reasoning_effort: effort }), [200, level]);
    assert.deepEqual(await chat({ reasoning: { effort } }), [200, level]);
    const anthropic = await routedLevel(t, PATHS.messages);
    assert.deepEqual(await anthropic({ output_config: { effort } }), [
      200,
      level,
    ]);
    const responses = await routedLevel(t, PATHS.responses);
    assert.deepEqual(await responses({ reasoning: { effort } }), [200, level]);
  });
}

void test('Claude Code effort decides over adaptive thinking, and disabled thinking over effort', async (t) => {
  const send = await routedLevel(t, PATHS.messages);
  const adaptive = { type: 'adaptive', display: 'omitted' };
  for (const [fields, level] of [
    [{ thinking: adaptive, output_config: { effort: 'low' } }, LOW],
    [{ thinking: adaptive, output_config: { effort: 'max' } }, HIGH],
    [{ thinking: adaptive }, MEDIUM],
    [
      {
        thinking: { type: 'enabled', budget_tokens: 1024 },
        output_config: { effort: 'high' },
      },
      HIGH,
    ],
    [{ thinking: { type: 'enabled', budget_tokens: 1024 } }, LOW],
    [
      { thinking: { type: 'disabled' }, output_config: { effort: 'high' } },
      OFF,
    ],
  ] as const)
    assert.deepEqual(await send(fields), [200, level], JSON.stringify(fields));
});

void test('reasoning fields the endpoint cannot read are ignored where they always were', async (t) => {
  const chat = await routedLevel(t, PATHS.chat);
  for (const [fields, level] of [
    [{ reasoning_effort: 'unheard-of' }, undefined],
    [{ reasoning_effort: 'constructor' }, undefined],
    [{ reasoning_effort: 3 }, undefined],
    [{ reasoning: 'yes' }, undefined],
    [{ reasoning: { max_tokens: -1 } }, undefined],
    [{ reasoning: { enabled: 'yes', exclude: 'no' } }, undefined],
    [{ reasoning_effort: 'high', reasoning: { enabled: false } }, OFF],
    [{ reasoning_effort: 'low', reasoning: { effort: 'high' } }, LOW],
    [{ reasoning: { effort: 'low', max_tokens: 3072 } }, LOW],
    [{ reasoning: { enabled: true } }, MEDIUM],
    [{ reasoning: { enabled: true, effort: 'none' } }, OFF],
  ] as const)
    assert.deepEqual(await chat(fields), [200, level], JSON.stringify(fields));
  const anthropic = await routedLevel(t, PATHS.messages);
  for (const fields of [
    { thinking: 'yes' },
    { thinking: { type: 'later' } },
    { thinking: { type: 'enabled', budget_tokens: -1 } },
    { output_config: 'high' },
    { output_config: { effort: 'unheard-of' } },
    { output_config: { format: null } },
  ])
    assert.deepEqual((await anthropic(fields))[0], 200, JSON.stringify(fields));
});

void test('Responses still refuses a reasoning level it cannot read', async (t) => {
  const send = await routedLevel(t, PATHS.responses);
  for (const effort of ['unheard-of', 'constructor', 3])
    assert.deepEqual(await send({ reasoning: { effort } }), [400]);
});
