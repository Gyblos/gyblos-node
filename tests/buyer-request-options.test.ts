import assert from 'node:assert/strict';
import test from 'node:test';

import { chatApi } from '@gyblos/buyer/chat-api';
import { CHAT_FORMATS, type ChatFormat } from '@gyblos/buyer/chat-fields';
import { FreeBuyerError } from '@gyblos/buyer/free-chat';
import { questionNeeds, servedOptions } from '@gyblos/buyer/option-needs';
import { REQUEST_OPTIONS } from '@gyblos/protocol/constants';

const { CHAT, MESSAGES, RESPONSES } = CHAT_FORMATS;
const { TEMPERATURE, TOP_P, PRESENCE_PENALTY, FREQUENCY_PENALTY, SEED } =
  REQUEST_OPTIONS;
const ONE_CALL = REQUEST_OPTIONS.PARALLEL_TOOL_CALLS;
const SELECTION = { modelId: 'synthetic', variant: null, quantization: null };
const ASK = [{ role: 'user', content: 'hi' }];
const REQUESTS = {
  [CHAT]: { path: '/v1/chat/completions', base: { messages: ASK } },
  [MESSAGES]: { path: '/v1/messages', base: { messages: ASK, max_tokens: 10 } },
  [RESPONSES]: { path: '/v1/responses', base: { input: 'hi' } },
} as const;
function read(format: ChatFormat, fields: Record<string, unknown>) {
  const { path, base } = REQUESTS[format];
  const api = chatApi(path);
  assert.ok(api);
  return api.parse(
    { model: 'synthetic', ...base, ...fields },
    SELECTION,
    100,
    false,
  );
}

void test('Chat reads its options as whole numbers that a seller may leave out', () => {
  const input = read(CHAT, {
    temperature: 0.2,
    top_p: 0.95,
    presence_penalty: -0.5,
    frequency_penalty: 2,
    seed: 42,
  });
  assert.deepEqual(input.options, {
    temperature: 200_000,
    top_p: 950_000,
    presence_penalty: -500_000,
    frequency_penalty: 2_000_000,
    seed: 42,
  });
  assert.deepEqual(questionNeeds(input), {
    optionNeeds: {
      wanted: [TEMPERATURE, TOP_P, PRESENCE_PENALTY, FREQUENCY_PENALTY, SEED],
      required: [],
    },
  });
});

void test('Messages reads temperature and top_p, and a seller may leave them out', () => {
  const input = read(MESSAGES, { temperature: 0, top_p: 1 });
  assert.deepEqual(input.options, { temperature: 0, top_p: 1_000_000 });
  assert.deepEqual(questionNeeds(input).optionNeeds?.required, []);
});

void test('Responses needs a seller that applies a temperature or top_p other than 1', () => {
  const input = read(RESPONSES, { temperature: 0.3, top_p: 1 });
  assert.deepEqual(input.options, { temperature: 300_000 });
  assert.deepEqual(questionNeeds(input), {
    optionNeeds: { wanted: [TEMPERATURE], required: [TEMPERATURE] },
  });
});

void test('a request that asks for nothing special carries no option', () => {
  for (const [format, fields] of [
    [CHAT, {}],
    [CHAT, { temperature: null, top_p: null, seed: null }],
    [CHAT, { presence_penalty: 0, frequency_penalty: 0 }],
    [MESSAGES, {}],
    [RESPONSES, { temperature: 1, top_p: 1 }],
    [RESPONSES, { temperature: null }],
  ] as const) {
    const input = read(format, fields);
    assert.equal(Object.hasOwn(input, 'options'), false);
    assert.equal(Object.hasOwn(input, 'preferred'), false);
    assert.deepEqual(questionNeeds(input), {});
  }
});

void test('a value outside its range is refused by name', () => {
  for (const [format, field, value] of [
    [CHAT, 'temperature', 2.1],
    [CHAT, 'temperature', -0.1],
    [CHAT, 'temperature', '0.5'],
    [CHAT, 'top_p', 1.5],
    [CHAT, 'presence_penalty', 3],
    [CHAT, 'frequency_penalty', -2.5],
    [CHAT, 'seed', 1.5],
    [CHAT, 'seed', 2 ** 60],
    [MESSAGES, 'temperature', true],
    [MESSAGES, 'top_p', []],
    [RESPONSES, 'temperature', { value: 1 }],
    [RESPONSES, 'top_p', -1],
  ] as const)
    assert.throws(
      () => read(format, { [field]: value }),
      (error) => error instanceof FreeBuyerError && error.param === field,
      `${format} ${field} ${JSON.stringify(value)}`,
    );
});

void test('a seed out of range says which numbers fit', () => {
  assert.throws(() => read(CHAT, { seed: 2 ** 60 }), {
    detail:
      'seed must be a whole number from -9007199254740991 to 9007199254740991',
  });
});

void test('a seller receives only the options its signed offer lists, and never the list of optional ones', () => {
  const input = read(CHAT, { temperature: 0.2, seed: 7 });
  const sent = (options?: string[]) =>
    servedOptions(input, options ? { options } : {});
  assert.deepEqual(sent([SEED]).options, { seed: 7 });
  assert.deepEqual(sent([SEED, TEMPERATURE]).options, {
    temperature: 200_000,
    seed: 7,
  });
  for (const nothing of [sent(), sent([TOP_P])])
    assert.equal(Object.hasOwn(nothing, 'options'), false);
  for (const each of [sent(), sent([SEED])])
    assert.equal(Object.hasOwn(each, 'preferred'), false);
});

void test('an option the program needs stays in the request even when the offer leaves it out', () => {
  const input = read(RESPONSES, { temperature: 0.3 });
  assert.deepEqual(servedOptions(input, {}).options, { temperature: 300_000 });
});

void test('the JSON format stays in the request when an optional option is left out', () => {
  const input = read(CHAT, {
    messages: [{ role: 'user', content: 'answer in JSON' }],
    response_format: { type: 'json_object' },
    temperature: 0.2,
  });
  const { JSON_OBJECT } = REQUEST_OPTIONS;
  for (const options of [[], [JSON_OBJECT]])
    assert.deepEqual(servedOptions(input, { options }).options, {
      response_format: { type: JSON_OBJECT },
    });
});

void test('one tool call at a time needs a seller that offers it, next to the options it may leave out', () => {
  const tool = { name: 'shell', description: 'Runs a command.' };
  const schema = { type: 'object', properties: {} };
  for (const [format, fields] of [
    [
      CHAT,
      {
        tools: [
          { type: 'function', function: { ...tool, parameters: schema } },
        ],
        parallel_tool_calls: false,
        temperature: 0.2,
      },
    ],
    [
      MESSAGES,
      {
        tools: [{ ...tool, input_schema: schema }],
        tool_choice: { type: 'auto', disable_parallel_tool_use: true },
        temperature: 0.2,
      },
    ],
  ] as const) {
    const input = read(format, fields);
    assert.deepEqual(input.options, {
      temperature: 200_000,
      parallel_tool_calls: false,
    });
    assert.deepEqual(questionNeeds(input).optionNeeds, {
      wanted: [TEMPERATURE, ONE_CALL],
      required: [ONE_CALL],
    });
    assert.deepEqual(servedOptions(input, { options: [ONE_CALL] }).options, {
      parallel_tool_calls: false,
    });
  }
});

void test('a request without options reaches the seller as the same object', () => {
  const input = read(CHAT, {});
  assert.equal(servedOptions(input, { options: [SEED] }), input);
});
