import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ROUTES } from '@gyblos/config';
import { createAnthropicEngine } from '@gyblos/engine-anthropic/engine';
import { MODEL } from '@gyblos/engine-ollama/constants';
import { createOllamaEngine } from '@gyblos/engine-ollama/engine';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import type { Engine } from '@gyblos/protocol/engine';
import type {
  RequestOptions,
  ResponseFormat,
} from '@gyblos/protocol/request-options';

const SCHEMA = { type: 'object', properties: { b: {}, a: {} } };
const OBJECT: ResponseFormat = { type: 'json_object' };
const NAMED: ResponseFormat = {
  type: 'json_schema',
  name: 'place',
  schema: JSON.stringify(SCHEMA),
};
const STRICT: ResponseFormat = {
  ...NAMED,
  description: 'Synthetic schema',
  strict: true,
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
  await assert.rejects(
    engine.generate({
      prompt: 'synthetic',
      maxTokens: 8,
      ...(options ? { options } : {}),
    }),
  );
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
const ollama = (options?: RequestOptions) =>
  sent(
    (fetchImpl) => createOllamaEngine('http://127.0.0.1:9', fetchImpl),
    options,
  );

void test('an OpenAI-compatible engine receives response_format as its API writes it', async () => {
  const plain = await openai();
  assert.equal(Object.hasOwn(plain, 'response_format'), false);
  assert.deepEqual(await openai({ response_format: OBJECT }), {
    ...plain,
    response_format: { type: 'json_object' },
  });
  assert.deepEqual(await openai({ response_format: NAMED, seed: 7 }), {
    ...plain,
    seed: 7,
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'place', schema: SCHEMA },
    },
  });
  assert.deepEqual(await openai({ response_format: STRICT }), {
    ...plain,
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'place',
        description: 'Synthetic schema',
        schema: SCHEMA,
        strict: true,
      },
    },
  });
});

void test('an Anthropic engine receives the schema in output_config', async () => {
  const plain = await anthropic();
  assert.equal(Object.hasOwn(plain, 'output_config'), false);
  assert.deepEqual(await anthropic({ response_format: STRICT }), {
    ...plain,
    output_config: { format: { type: 'json_schema', schema: SCHEMA } },
  });
});

void test('an API engine receives a pattern and a schema that refers to itself unchanged', async () => {
  const schema = {
    type: 'object',
    properties: {
      day: { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' },
      children: { type: 'array', items: { $ref: '#' } },
    },
  };
  const asked: RequestOptions = {
    response_format: { ...NAMED, schema: JSON.stringify(schema) },
  };
  assert.deepEqual((await openai(asked)).response_format, {
    type: 'json_schema',
    json_schema: { name: 'place', schema },
  });
  assert.deepEqual((await anthropic(asked)).output_config, {
    format: { type: 'json_schema', schema },
  });
});

void test('Ollama receives the format beside its options and keeps its fixed answer', async () => {
  const plain = await ollama();
  assert.equal(Object.hasOwn(plain, 'format'), false);
  assert.deepEqual(await ollama({ response_format: OBJECT }), {
    ...plain,
    format: 'json',
  });
  assert.deepEqual(await ollama({ response_format: STRICT }), {
    ...plain,
    format: SCHEMA,
  });
});
