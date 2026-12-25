import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ROUTES } from '@gyblos/config';
import { MODEL } from '@gyblos/engine-ollama/constants';
import { createOllamaEngine } from '@gyblos/engine-ollama/engine';
import { ENGINE_ERROR_CODES } from '@gyblos/protocol/constants';

const TEXT = { type: 'string' };
const fields = (count: number, value: unknown = TEXT) =>
  Object.fromEntries(
    Array.from({ length: count }, (_, index) => [`field${index}`, value]),
  );
const object = (properties: object, rest: object = {}) => ({
  type: 'object',
  properties,
  ...rest,
});

async function outcome(schema: unknown, status = 503) {
  const formats: unknown[] = [];
  const engine = createOllamaEngine('http://127.0.0.1:9', async (url, init) => {
    if (String(url).endsWith(ROUTES.ollamaTags))
      return Response.json({
        models: [{ name: MODEL.name, digest: MODEL.digest }],
      });
    formats.push(JSON.parse(String(init?.body)).format);
    return new Response(null, { status });
  });
  const code = await engine
    .generate({
      prompt: 'synthetic',
      maxTokens: 8,
      options: {
        response_format: schema
          ? {
              type: 'json_schema',
              name: 'answer',
              schema: JSON.stringify(schema),
            }
          : { type: 'json_object' },
      },
    })
    .then(
      () => undefined,
      (error: { code?: string }) => error.code,
    );
  return { code, formats };
}

for (const [shape, schema] of Object.entries({
  'one hundred fields': object(fields(100), {
    required: Object.keys(fields(100)),
  }),
  'five levels of twenty fields': [1, 2, 3, 4, 5].reduce<unknown>(
    (inner) => object({ ...fields(19), inner }),
    TEXT,
  ),
  'definitions, used twice or not at all': object(
    { from: { $ref: '#/$defs/place' }, to: { $ref: '#/$defs/place' } },
    {
      $defs: { place: object(fields(20)), unused: object(fields(2_000)) },
    },
  ),
  'a field that is called pattern': object({ pattern: TEXT }),
  'fields that are called like the length limits': object({
    maxLength: { type: 'integer', maximum: 1_000_000 },
    minItems: { type: 'integer', minimum: 1_000_000 },
  }),
  'texts and lists of up to 100,000 characters and items in total': object({
    ...fields(49, { ...TEXT, minLength: 1, maxLength: 1_999 }),
    names: { type: 'array', items: TEXT, minItems: 1, maxItems: 1_999 },
  }),
  'two hundred and fifty names': object({
    country: { enum: Object.keys(fields(250)) },
  }),
  'a list of ten kinds of item': {
    type: 'array',
    items: {
      anyOf: Array.from({ length: 10 }, (_, kind) =>
        object({ kind: { const: kind }, ...fields(5) }),
      ),
    },
  },
}))
  void test(`Ollama receives an ordinary schema: ${shape}`, async () => {
    const { code, formats } = await outcome(schema);
    assert.deepEqual(formats, [schema]);
    assert.equal(code, ENGINE_ERROR_CODES.UNAVAILABLE);
  });

for (const [shape, schema] of Object.entries({
  'too many values': object(fields(500)),
  'too many values once its references are followed': {
    anyOf: Array.from({ length: 15 }, () => ({ $ref: '#/$defs/wide' })),
    $defs: { wide: object(fields(100)) },
  },
  'a reference to itself': object({
    children: { type: 'array', items: { $ref: '#' } },
  }),
  'too many choices open at once': [1, 2, 3].reduce<unknown>(
    (inner) => ({
      type: 'array',
      items: { anyOf: Array.from({ length: 4 }, () => inner) },
    }),
    TEXT,
  ),
  'too many names': object({ word: { enum: Object.keys(fields(251)) } }),
  'a reference that leads nowhere': { $ref: '#/$defs/missing' },
  'a reference to another document': { $ref: 'https://example.invalid/a' },
  'a reference with an escaped name': {
    $ref: '#/$defs/a~1b',
    $defs: { 'a~1b': TEXT },
  },
  'a pattern': object({ day: { ...TEXT, pattern: '^[0-9]{4}$' } }),
  'a pattern that is a list': object({ day: { ...TEXT, pattern: ['a'] } }),
  'a reference that is a list': { $ref: ['#/$defs/day'] },
  ...Object.fromEntries(
    ['minLength', 'maxLength', 'minItems', 'maxItems'].map((limit) => [
      `a ${limit} over 100,000`,
      object({ word: { [limit]: 100_001 } }),
    ]),
  ),
  'texts and lists of more than 100,000 characters and items in total': object({
    ...fields(50, { ...TEXT, maxLength: 1_999 }),
    names: { type: 'array', items: TEXT, maxItems: 51 },
  }),
  'a long text next to a negative limit': object({
    ...fields(1, { ...TEXT, maxLength: 100_001 }),
    names: { type: 'array', items: TEXT, maxItems: -100_000 },
  }),
  'a long text that is used many times': object(
    fields(20, { $ref: '#/$defs/story' }),
    { $defs: { story: { ...TEXT, maxLength: 5_001 } } },
  ),
  'a pattern behind a reference': {
    $ref: '#/$defs/day',
    $defs: { day: { ...TEXT, pattern: '^[0-9]{4}$' } },
  },
}))
  void test(`a schema that the Ollama engine does not serve is refused before Ollama: ${shape}`, async () => {
    assert.deepEqual(await outcome(schema), {
      code: ENGINE_ERROR_CODES.REJECTED,
      formats: [],
    });
  });

for (const [asked, schema, status, code] of [
  ['a schema it answers 500 to', TEXT, 500, ENGINE_ERROR_CODES.REJECTED],
  ['a schema while it is down', TEXT, 503, ENGINE_ERROR_CODES.UNAVAILABLE],
  ['any JSON', undefined, 500, ENGINE_ERROR_CODES.UNAVAILABLE],
] as const)
  void test(`Ollama asked for ${asked} fails with ${code}`, async () => {
    assert.equal((await outcome(schema, status)).code, code);
  });

const BYTES = 64_000;
const CPU_MS = 200;
const wide = (rest: object) => {
  const count = Math.floor((BYTES - JSON.stringify(rest).length) / 10);
  return {
    ...rest,
    ...Object.fromEntries(
      Array.from({ length: count }, (_, index) => [`k${index}`, 1]),
    ),
  };
};
for (const [shape, schema] of Object.entries({
  'its start': wide({ $ref: '#' }),
  'each other': wide({
    $ref: '#/$defs/a',
    $defs: { a: { $ref: '#/$defs/b' }, b: { $ref: '#' } },
  }),
  'one long name many times': {
    $ref: '#/$defs/all',
    $defs: {
      ['n'.repeat(BYTES / 3)]: TEXT,
      one: { $ref: `#/$defs/${'n'.repeat(BYTES / 3)}` },
      all: object(fields(600, { $ref: '#/$defs/one' })),
    },
  },
}))
  void test(`a schema of 64 KB whose references lead to ${shape} is refused at once`, async () => {
    assert.ok(JSON.stringify(schema).length <= 64 * 1024);
    await outcome(TEXT);
    const before = process.cpuUsage();
    const { code } = await outcome(schema);
    const { user, system } = process.cpuUsage(before);
    assert.equal(code, ENGINE_ERROR_CODES.REJECTED);
    assert.ok((user + system) / 1000 < CPU_MS, `${(user + system) / 1000} ms`);
  });
