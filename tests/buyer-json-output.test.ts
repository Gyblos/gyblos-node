import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import type { ChatResult } from '@gyblos/buyer/free-sse';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import {
  ENGINE_DONE_REASONS,
  REQUEST_OPTIONS,
} from '@gyblos/protocol/constants';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import {
  requestedOptions,
  type ResponseFormat,
} from '@gyblos/protocol/request-options';
import { TOOL_LIMITS } from '@gyblos/protocol/tools';

import { operatorFetch } from './support/buyer-http-auth';
import { events, host, MODEL, SHELL } from './support/buyer-responses';

const { JSON_OBJECT, JSON_SCHEMA, JSON_WITH_TOOLS } = REQUEST_OPTIONS;
const PATHS = {
  chat: '/v1/chat/completions',
  messages: '/v1/messages',
  responses: '/v1/responses',
} as const;
type Path = keyof typeof PATHS;
type Fields = Readonly<Record<string, unknown>>;

const SCHEMA = {
  type: 'object',
  properties: { city: { type: 'string' } },
  required: ['city'],
  additionalProperties: false,
};
const NAMED = { name: 'place', schema: SCHEMA };
const ask = (content: string) => ({
  chat: { messages: [{ role: 'user', content }] },
  messages: { messages: [{ role: 'user', content }], max_tokens: 64 },
  responses: { input: content },
});
const JSON_ANSWER: ChatResult = {
  text: '{"city":"Lima"}',
  usage: { inputTokens: 7, outputTokens: 5 },
  finishReason: ENGINE_DONE_REASONS.STOP,
};
const SHAPES = [
  ['chat', 'response_format', (format) => ({ response_format: format })],
  ['responses', 'text.format', (format) => ({ text: { format } })],
  [
    'messages',
    'output_config.format',
    (format) => ({ output_config: { format } }),
  ],
  ['messages', 'output_format', (format) => ({ output_format: format })],
] as const satisfies readonly [Path, string, (format: unknown) => Fields][];
const schemaIn = (
  path: Path,
  { name, ...rest }: Fields & { name?: unknown },
) =>
  path === 'chat'
    ? { type: JSON_SCHEMA, json_schema: { name, ...rest } }
    : path === 'responses'
      ? { type: JSON_SCHEMA, name, ...rest }
      : { type: JSON_SCHEMA, schema: rest.schema };

async function endpoint(t: TestContext, result = JSON_ANSWER) {
  const seen: FreeExecutionBuildInput[] = [];
  const server = await host(result, seen);
  t.after(server.close);
  const send = async (
    path: Path,
    fields: Fields,
    content = 'Answer in JSON: where?',
  ) => {
    const response = await operatorFetch(
      server.url.replace(PATHS.chat, PATHS[path]),
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: MODEL,
          ...ask(content)[path],
          ...fields,
        }),
      },
    );
    return { status: response.status, body: await response.text() };
  };
  const refused = async (...request: Parameters<typeof send>) => {
    const { status, body } = await send(...request);
    assert.equal(status, 400, body);
    const { error } = JSON.parse(body);
    return { param: error.param, message: error.message };
  };
  const formatOf = () => {
    const { options } = seen.at(-1)!;
    return options?.response_format;
  };
  return { seen, send, refused, formatOf };
}

void test('a JSON schema reaches the request the same way from each of the three formats', async (t) => {
  const { seen, send, formatOf } = await endpoint(t);
  for (const [path, field, shape] of SHAPES) {
    const { status, body } = await send(path, shape(schemaIn(path, NAMED)));
    assert.equal(status, 200, `${field} ${body}`);
    const name = path === 'messages' ? 'response' : NAMED.name;
    const expected: ResponseFormat = {
      type: JSON_SCHEMA,
      name,
      schema: JSON.stringify(SCHEMA),
    };
    assert.deepEqual(formatOf(), expected, field);
    assert.deepEqual(requestedOptions(seen.at(-1)!), [JSON_SCHEMA]);
  }
});

void test('a description and strict travel only when the program sends them', async (t) => {
  const { send, formatOf } = await endpoint(t);
  for (const [path, , shape] of SHAPES.slice(0, 2)) {
    const asked = { ...NAMED, description: 'A place', strict: true };
    await send(path, shape(schemaIn(path, asked)));
    assert.deepEqual(formatOf(), {
      type: JSON_SCHEMA,
      name: NAMED.name,
      description: 'A place',
      schema: JSON.stringify(SCHEMA),
      strict: true,
    });
    for (const strict of [false, null]) {
      const plain = { ...NAMED, description: null, strict };
      await send(path, shape(schemaIn(path, plain)));
      assert.deepEqual(formatOf(), {
        type: JSON_SCHEMA,
        name: NAMED.name,
        schema: JSON.stringify(SCHEMA),
      });
    }
    const long = 'x'.repeat(TOOL_LIMITS.descriptionBytes + 1);
    await send(path, shape(schemaIn(path, { ...NAMED, description: long })));
    const format = formatOf();
    assert.ok(format?.type === JSON_SCHEMA);
    assert.equal(format.description?.length, TOOL_LIMITS.descriptionBytes);
  }
});

void test('json_object needs the word JSON in some message', async (t) => {
  const { seen, send, refused, formatOf } = await endpoint(t);
  const object = { type: JSON_OBJECT };
  for (const [path, field, shape] of SHAPES.slice(0, 2)) {
    assert.deepEqual(await refused(path, shape(object), 'Where?'), {
      param: field,
      message: 'to use json_object, a message must contain the word JSON',
    });
    assert.equal(seen.length, 0);
    for (const word of ['Reply with json.', 'As JSON, please']) {
      assert.equal((await send(path, shape(object), word)).status, 200);
      assert.deepEqual(formatOf(), object);
    }
    seen.length = 0;
  }
  const system = await send('responses', {
    text: { format: object },
    instructions: 'Always answer in JSON.',
    input: 'Where?',
  });
  assert.equal(system.status, 200);
  const schema = schemaIn('chat', NAMED);
  assert.equal(
    (await send('chat', { response_format: schema }, 'Where?')).status,
    200,
  );
});

void test('plain text asks for nothing', async (t) => {
  const { seen, send } = await endpoint(t);
  for (const [path, , shape] of SHAPES)
    for (const plain of path === 'messages' ? [null] : [null, { type: 'text' }])
      for (const fields of [shape(plain), {}]) {
        assert.equal((await send(path, fields)).status, 200);
        assert.equal(Object.hasOwn(seen.at(-1)!, 'options'), false);
      }
});

void test('a schema that cannot be used is refused by its field, before any seller', async (t) => {
  const { seen, refused } = await endpoint(t);
  const jsonSchema = 'the JSON schema is not valid or is larger than 64 KB';
  assert.equal(TOOL_LIMITS.jsonBytes, 64 * 1024);
  const deep = JSON.parse('{"a":'.repeat(200) + '1' + '}'.repeat(200));
  const big = { ...SCHEMA, description: 'x'.repeat(TOOL_LIMITS.jsonBytes) };
  for (const [path, field, shape] of SHAPES) {
    for (const schema of [undefined, null, 'object', [], true, big, deep])
      assert.deepEqual(
        await refused(path, shape(schemaIn(path, { ...NAMED, schema }))),
        { param: field, message: jsonSchema },
      );
    if (path === 'messages') continue;
    for (const name of [undefined, '', 'two words', 'x'.repeat(65)])
      assert.deepEqual(
        await refused(path, shape(schemaIn(path, { ...NAMED, name }))),
        {
          param: field,
          message:
            'the JSON schema needs a name of 1 to 64 letters, digits, _ or -',
        },
      );
    if (path === 'chat')
      for (const flat of [{ type: JSON_SCHEMA }, schemaIn('responses', NAMED)])
        assert.deepEqual(await refused(path, shape(flat)), {
          param: field,
          message: jsonSchema,
        });
    for (const extra of [{ strict: 'yes' }, { grammar: 'x' }])
      assert.deepEqual(
        await refused(path, shape(schemaIn(path, { ...NAMED, ...extra }))),
        { param: field, message: jsonSchema },
      );
  }
  assert.equal(seen.length, 0);
});

void test('a format no API has is refused by its field', async (t) => {
  const { seen, refused } = await endpoint(t);
  for (const [path, field, shape] of SHAPES)
    for (const format of [
      'json',
      [],
      {},
      { type: 'grammar', grammar: 'x' },
      { type: 'text', extra: 1 },
      { type: JSON_OBJECT, extra: 1 },
      ...(path === 'messages' ? [{ type: 'text' }, { type: JSON_OBJECT }] : []),
    ])
      assert.deepEqual(
        await refused(path, shape(format)),
        {
          param: field,
          message: `${field} is not supported yet; remove it or send its default`,
        },
        `${field} ${JSON.stringify(format)}`,
      );
  const format = schemaIn('messages', NAMED);
  const both = { output_config: { format }, output_format: format };
  assert.equal((await refused('messages', both)).param, 'output_format');
  assert.equal(seen.length, 0);
});

void test('with tools, the request asks for JSON together with tools', async (t) => {
  const { seen, send } = await endpoint(t);
  const { parameters, name } = SHELL;
  const tools: Record<Path, Fields> = {
    chat: { tools: [{ type: 'function', function: { name, parameters } }] },
    messages: { tools: [{ name, input_schema: parameters }] },
    responses: { tools: [SHELL] },
  };
  for (const [path, , shape] of SHAPES) {
    const format = shape(schemaIn(path, NAMED));
    assert.equal((await send(path, { ...tools[path], ...format })).status, 200);
    assert.deepEqual(requestedOptions(seen.at(-1)!), [
      JSON_SCHEMA,
      JSON_WITH_TOOLS,
    ]);
  }
});

void test('the schema counts toward the size of the conversation, so the tool compacts', async (t) => {
  const { seen, send } = await endpoint(t);
  const content = 'x'.repeat(BATCH_CHANNEL.inputBytes - 64);
  for (const [path, , shape] of SHAPES) {
    assert.equal((await send(path, {}, content)).status, 200);
    const fields = shape(schemaIn(path, NAMED));
    const { status, body } = await send(path, fields, content);
    assert.equal(status, 400);
    const { error } = JSON.parse(body);
    if (path === 'messages') assert.match(error.message, /^prompt is too long/);
    else assert.equal(error.code, 'context_length_exceeded');
  }
  assert.equal(seen.length, SHAPES.length);
});

void test('the token estimate for Messages counts the schema', async (t) => {
  const server = await host(JSON_ANSWER, []);
  t.after(server.close);
  const url = server.url.replace(PATHS.chat, '/v1/messages/count_tokens');
  const count = async (fields: Fields) => {
    const response = await operatorFetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: MODEL, ...ask('Hi').messages, ...fields }),
    });
    return Number((await response.json()).input_tokens);
  };
  const plain = await count({});
  const bytes = JSON.stringify(schemaIn('messages', NAMED)).length;
  for (const [path, , shape] of SHAPES.slice(2)) {
    const grown = (await count(shape(schemaIn(path, NAMED)))) - plain;
    assert.ok(grown >= bytes / 4 && grown <= bytes / 4 + 2, String(grown));
  }
  assert.equal(await count({ output_config: { effort: 'low' } }), plain);
  const format = schemaIn('messages', NAMED);
  const both = { output_config: { format }, output_format: format };
  assert.ok((await count(both)) > plain);
});

void test('JSON streams as it arrives, and an answer that is cut or is not JSON is delivered whole', async (t) => {
  const results = [
    JSON_ANSWER,
    { ...JSON_ANSWER, text: '{"ci', finishReason: ENGINE_DONE_REASONS.LENGTH },
    { ...JSON_ANSWER, text: 'I do not know' },
  ];
  for (const result of results) {
    const { send } = await endpoint(t, result);
    const response_format = schemaIn('chat', NAMED);
    const whole = JSON.parse((await send('chat', { response_format })).body);
    assert.equal(whole.choices[0].message.content, result.text);
    assert.equal(whole.choices[0].finish_reason, result.finishReason);
    const { status, body } = await send('responses', {
      text: { format: schemaIn('responses', NAMED) },
      stream: true,
    });
    assert.equal(status, 200);
    const deltas = events(body).filter(
      ({ type }) => type === 'response.output_text.delta',
    );
    assert.equal(deltas.map(({ delta }) => delta).join(''), result.text);
  }
});
