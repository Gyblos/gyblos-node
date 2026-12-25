import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ROUTES } from '@gyblos/config';
import { createAnthropicEngine } from '@gyblos/engine-anthropic/engine';
import { MODEL } from '@gyblos/engine-ollama/constants';
import { createOllamaEngine } from '@gyblos/engine-ollama/engine';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import type { Engine, EngineInput } from '@gyblos/protocol/engine';
import type { RequestOptions } from '@gyblos/protocol/request-options';

const EVERY: RequestOptions = {
  temperature: 700_000,
  top_p: 900_000,
  presence_penalty: -500_000,
  frequency_penalty: 250_000,
  seed: 7,
};
const API = {
  base: 'http://127.0.0.1:9/v1',
  model: 'synthetic-model',
  contextTokens: 32_768,
  recountable: false,
};

async function sent(
  create: (fetchImpl: typeof fetch) => Engine,
  options?: RequestOptions,
) {
  const bodies: Record<string, unknown>[] = [];
  const engine = create(async (url, init) => {
    if (String(url).endsWith(ROUTES.ollamaTags))
      return Response.json({
        models: [{ name: MODEL.name, digest: MODEL.digest }],
      });
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(null, { status: 500 });
  });
  const input: EngineInput = {
    prompt: 'synthetic',
    maxTokens: 8,
    ...(options ? { options } : {}),
  };
  await assert.rejects(engine.generate(input));
  assert.equal(bodies.length, 1);
  return bodies[0]!;
}
const openai = (options?: RequestOptions) =>
  sent((fetchImpl) => createOpenAiEngine(API, fetchImpl), options);
const anthropic = (options?: RequestOptions) =>
  sent(
    (fetchImpl) =>
      createAnthropicEngine(
        { ...API, base: 'http://127.0.0.1:9', apiKey: 'synthetic' },
        fetchImpl,
      ),
    options,
  );
const ollama = async (options?: RequestOptions) =>
  (
    await sent(
      (fetchImpl) => createOllamaEngine('http://127.0.0.1:9', fetchImpl),
      options,
    )
  ).options;

void test('an OpenAI-compatible engine receives each option by its API name, as a decimal', async () => {
  const plain = await openai();
  assert.deepEqual(await openai(EVERY), {
    ...plain,
    temperature: 0.7,
    top_p: 0.9,
    presence_penalty: -0.5,
    frequency_penalty: 0.25,
    seed: 7,
  });
  for (const name of Object.keys(EVERY))
    assert.equal(Object.hasOwn(plain, name), false, name);
});

void test('an Anthropic engine receives temperature and top_p', async () => {
  const plain = await anthropic();
  assert.deepEqual(
    await anthropic({ temperature: 1_000_000, top_p: 990_000 }),
    {
      ...plain,
      temperature: 1,
      top_p: 0.99,
    },
  );
  assert.equal(Object.hasOwn(plain, 'temperature'), false);
});

void test('Ollama keeps its fixed answer unless the request asks for another sampling', async () => {
  const limits = { num_predict: 8, num_ctx: 2048 };
  const fixed = { temperature: 0, seed: 42 };
  assert.deepEqual(await ollama(), { ...limits, ...fixed });
  assert.deepEqual(await ollama({ seed: 7 }), {
    ...limits,
    ...fixed,
    seed: 7,
  });
  assert.deepEqual(await ollama({ presence_penalty: 1_000_000 }), {
    ...limits,
    ...fixed,
    presence_penalty: 1,
  });
  assert.deepEqual(await ollama({ temperature: 700_000 }), {
    ...limits,
    temperature: 0.7,
  });
  assert.deepEqual(await ollama({ top_p: 500_000 }), { ...limits, top_p: 0.5 });
  assert.deepEqual(await ollama(EVERY), {
    ...limits,
    temperature: 0.7,
    top_p: 0.9,
    presence_penalty: -0.5,
    frequency_penalty: 0.25,
    seed: 7,
  });
});
