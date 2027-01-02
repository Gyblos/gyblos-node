import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { asMap } from './support/gateway';
import { completion, merchantFlow } from './support/gateway-merchant-flow';

const usage = { prompt_tokens: 25, completion_tokens: 8, total_tokens: 33 };
const tool = { type: 'function', function: { name: 'query', parameters: {} } };
const call = (id: string, name = 'query', args = '{"id":1}') => ({
  id,
  type: 'function',
  function: { name, arguments: args },
});
type Call = ReturnType<typeof call>;
function answer(
  stream: boolean,
  calls: Call[],
  reason: string,
  content: string | null = null,
  tokens = usage,
) {
  if (!stream)
    return Response.json({
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content, tool_calls: calls },
          finish_reason: reason,
        },
      ],
      usage: tokens,
    });
  const event = (value: unknown) => 'data: ' + JSON.stringify(value) + '\n\n';
  const delta = {
    content,
    tool_calls: calls.map((item, index) => ({ index, ...item })),
  };
  return new Response(
    event({ choices: [{ index: 0, delta, finish_reason: null }] }) +
      event({ choices: [{ index: 0, delta: {}, finish_reason: reason }] }) +
      event({ choices: [], usage: tokens }) +
      'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  );
}
async function forced(
  t: TestContext,
  respond: (stream: boolean, input: Record<string, unknown>) => Response,
  options: Record<string, unknown> = {},
) {
  const results: { status: number; text: string }[] = [];
  const f = await merchantFlow(t, {
    send: async (request) => {
      const input = await asMap(new Response(await request.text()));
      return Array.isArray(input.tools)
        ? respond(input.stream === true, input)
        : completion('ok', input.stream === true);
    },
  });
  for (const stream of [false, true]) {
    const input = f.input(stream);
    Object.assign(input.chat, { tools: [tool], ...options });
    if (options.max_completion_tokens)
      Reflect.deleteProperty(input.chat, 'max_tokens');
    const response = await f.run(input);
    const text = await response.text();
    results.push({ status: response.status, text });
    const { requestId, seller } = input;
    const receipt = await f
      .service()
      .operator.run('receipt', { requestId, seller }, t.signal);
    assert.ok([200, 422].includes(receipt.status), text);
    assert.equal((await f.run(f.input())).status, 200);
  }
  return results;
}

void test('an answer the customer cuts or malforms is charged and never blocks the seller', async (t) => {
  const cut = call('a', 'query', '{"id":');
  for (const [calls, reason, final, options] of [
    [[cut], 'length', 'length', {}],
    [[call('a'), cut], 'length', 'length', {}],
    [[], 'length', 'length', {}],
    [[], 'stop', 'stop', {}],
    [[], 'content_filter', 'stop', {}],
    [[], 'model_length', 'length', {}],
    [[call('a')], 'stop', 'tool_calls', {}],
    [
      [call('a'), call('b')],
      'tool_calls',
      'tool_calls',
      { parallel_tool_calls: false },
    ],
    [[call('a', 'unknown')], 'tool_calls', 'stop', {}],
    [[call('a', 'query', 'text')], 'tool_calls', 'stop', {}],
    [[call('x'.repeat(65))], 'tool_calls', 'stop', {}],
    [[call('a')], 'tool_calls', 'stop', { tool_choice: 'none' }],
  ] as const)
    for (const { status, text } of await forced(
      t,
      (stream) => answer(stream, [...calls], reason),
      options,
    )) {
      assert.equal(status, 200);
      assert.match(text, new RegExp(`"finish_reason":"${final}"`));
      assert.match(text, /"completion_tokens":8/);
      assert.equal(text.includes('"tool_calls":['), final === 'tool_calls');
      assert.equal(text.includes('"id":"b"'), false);
    }
});

void test('a request its engine rejects as invalid is released without charge', async (t) => {
  for (const code of [400, 413, 422, 429])
    for (const { status, text } of await forced(t, () =>
      Response.json({ error: { message: 'private-canary' } }, { status: code }),
    )) {
      assert.equal(status, 422);
      assert.match(text, /gyblos_never_sent/);
      assert.doesNotMatch(text, /canary/);
    }
});

void test('a prompt longer than the offer is charged at the input limit the customer accepted', async (t) => {
  const long = {
    prompt_tokens: 9000,
    completion_tokens: 8,
    total_tokens: 9008,
  };
  for (const { status, text } of await forced(t, (stream) =>
    answer(stream, [], 'stop', 'hi', long),
  )) {
    assert.equal(status, 200);
    assert.match(text, /"prompt_tokens":4096/);
    assert.match(text, /"total_tokens":4104/);
  }
});

void test('an answer that ends before its first token is settled and never blocks the seller', async (t) => {
  const none = { prompt_tokens: 25, completion_tokens: 0, total_tokens: 25 };
  for (const { status, text } of await forced(t, (stream) =>
    answer(stream, [], 'stop', null, none),
  )) {
    assert.equal(status, 200);
    assert.match(text, /"completion_tokens":0/);
  }
});

void test('a refusal sent inside a stream is released only before any output', async (t) => {
  const event = (value: unknown) => 'data: ' + JSON.stringify(value) + '\n\n';
  const headers = { 'content-type': 'text/event-stream' };
  const error = { message: 'private-canary', code: 400 };
  const refused = event({ error }) + 'data: [DONE]\n\n';
  const replies = await forced(t, (stream) =>
    stream
      ? new Response(refused, { headers })
      : Response.json({ error }, { status: 400 }),
  );
  for (const { status, text } of replies) {
    assert.equal(status, 422);
    assert.match(text, /gyblos_never_sent/);
    assert.doesNotMatch(text, /canary/);
  }
  const started = event({
    choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: null }],
  });
  for (const body of [started + refused, event({ error: { code: 500 } })]) {
    const f = await merchantFlow(t, {
      send: async () => new Response(body, { headers }),
    });
    const response = await f.run(f.input(true));
    assert.doesNotMatch(
      await response.text().catch(() => ''),
      /gyblos_never_sent|canary/,
    );
    assert.notEqual((await f.run(f.input())).status, 200);
  }
});

void test('the output limit reaches every engine and caps what it can charge', async (t) => {
  const over = {
    prompt_tokens: 25,
    completion_tokens: 1500,
    total_tokens: 1525,
  };
  for (const { status, text } of await forced(
    t,
    (stream, input) => {
      assert.equal(input.max_tokens, 1024);
      assert.equal(input.max_completion_tokens, undefined);
      return answer(stream, [], 'stop', 'hi', over);
    },
    { max_completion_tokens: 1024 },
  )) {
    assert.equal(status, 200);
    assert.match(text, /"completion_tokens":1024/);
    assert.match(text, /"total_tokens":1049/);
  }
});

void test('broken text from the engine is repaired and never blocks the seller', async (t) => {
  for (const { status, text } of await forced(t, (stream) =>
    answer(stream, [], 'stop', 'a\ud800b'),
  )) {
    assert.equal(status, 200);
    assert.match(text, /a\ufffdb/);
  }
});
