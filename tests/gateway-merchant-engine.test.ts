import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { record, type Chat } from '@gyblos/gateway/contract';
import {
  createMerchantEngine,
  type MerchantEngineSettings,
} from '@gyblos/gateway/merchant-engine';
import { StreamMeter } from '@gyblos/gateway/usage';

const settings: MerchantEngineSettings = {
  endpoint: 'http://127.0.0.1:11434/v1/chat/completions',
  model: 'qwen3-0.6b',
  upstreamModel: 'qwen3:0.6b',
  maxConcurrentRequests: 1,
};
const question: Chat = {
  model: settings.model,
  messages: [{ role: 'user', content: 'input-canary' }],
  max_tokens: 50,
};
const usage = { prompt_tokens: 8, completion_tokens: 3, total_tokens: 11 };
const message = { role: 'assistant', content: 'answer' };
const choice = { index: 0, message, finish_reason: 'stop' };
const answer = { choices: [choice], usage, model: settings.upstreamModel };
const streamChat = {
  ...question,
  stream: true,
  stream_options: { include_usage: false },
};
const options = {
  headers: { 'content-type': 'text/event-stream; charset=utf-8' },
};
const signal = new AbortController().signal;
const encoded = new TextEncoder();
const event = (data: unknown) => 'data: ' + JSON.stringify(data) + '\n\n';
const delta = (content: string) =>
  event({ choices: [{ index: 0, delta: { content }, finish_reason: null }] });
const finish = event({
  choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
});
const count = event({ choices: [], usage });
const done = 'data: [DONE]\n\n';
const tool = {
  type: 'function',
  function: { name: 'query', parameters: { type: 'object' } },
};

void test('merchant engine selects one model and keeps HTTP credentials confined to a fixed upstream', async () => {
  const secret = 'operator-key-canary';
  const hidden = 'hidden-canary';
  const id = randomUUID();
  const sent: Request[] = [];
  const config = {
    ...settings,
    endpoint: 'https://provider.example/v1/chat/completions',
    apiKey: secret,
    upstreamModel: 'company/upstream-v2',
  };
  const engine = createMerchantEngine(config, async (req) => {
    sent.push(req);
    return Response.json(
      {
        model: 'company/upstream-v2',
        id: hidden,
        gyblos_payment: hidden,
        choices: [
          {
            ...choice,
            message: { ...message, internal: hidden },
            extra: hidden,
          },
        ],
        usage: { ...usage, details: hidden },
      },
      { headers: { 'set-cookie': hidden } },
    );
  });
  config.endpoint = 'https://unrelated.example/v1/chat/completions';
  const result = await engine.execute(id, question, signal);
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('x-request-id'), id);
  assert.equal(result.headers.has('set-cookie'), false);
  const text = await result.text();
  assert.ok(!text.includes(secret) && !text.includes(hidden));
  const payload: unknown = JSON.parse(text);
  assert.ok(record(payload));
  assert.equal(payload.model, settings.model);
  assert.deepEqual(payload.usage, usage);
  assert.deepEqual(payload.choices, [choice]);
  assert.equal(sent.length, 1);
  const req = sent[0];
  assert.ok(req);
  assert.equal(req.url, 'https://provider.example/v1/chat/completions');
  assert.equal(req.redirect, 'error');
  assert.equal(req.headers.get('authorization'), 'Bearer ' + secret);
  assert.equal(req.headers.get('x-request-id'), id);
  assert.equal(req.method, 'POST');
  assert.deepEqual(await req.json(), {
    ...question,
    model: 'company/upstream-v2',
  });
});

void test('merchant engine refuses invalid destinations, capacity and input before sending', async () => {
  for (const invalid of [
    { endpoint: 'http://provider.example/v1/chat/completions' },
    { endpoint: 'https://user:pass@provider.example/v1/chat/completions' },
    { endpoint: 'http://127.0.0.1/v1/chat/completions?api_key=secret' },
    { endpoint: 'http://127.0.0.1/v1/models' },
    { maxConcurrentRequests: 0 },
    { maxConcurrentRequests: 201 },
    { maxConcurrentRequests: 1.5 },
    { timeoutMs: 0 },
    { apiKey: 'bad\nkey' },
    { upstreamModel: '' },
  ])
    assert.throws(
      () => createMerchantEngine({ ...settings, ...invalid }),
      /configuration_error/,
    );
  let sent = 0;
  const engine = createMerchantEngine(settings, async () => {
    sent++;
    return Response.json(answer);
  });
  for (const change of [
    { model: 'other' },
    { url: 'https://unknown.example' },
    { stream_options: { provider: 'unsafe' } },
    { stream_options: { include_usage: true } },
    { temperature: {} },
    { temperature: -1 },
    { top_p: 'bad' },
    { parallel_tool_calls: 'yes' },
    { tools: 'unsafe' },
    { tools: [{ type: 'function', function: { name: 3 } }] },
    {
      tools: [tool],
      tool_choice: { type: 'function', function: { name: 'missing' } },
    },
    { stop: [34] },
    { frequency_penalty: [] },
    { presence_penalty: false },
    { seed: 'value' },
    { response_format: 'invalid' },
    { reasoning_effort: {} },
    {
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image_url',
              image_url: { url: 'https://unknown.example' },
            },
          ],
        },
      ],
    },
    { max_tokens: undefined, max_completion_tokens: null },
    { messages: [{ role: 'video', content: 'unsupported' }] },
    {
      messages: [
        { role: 'user', content: 'test', image_url: 'https://example.org' },
      ],
    },
    { max_tokens: -1 },
    { max_tokens: 0 },
    { max_tokens: 10, max_completion_tokens: 20 },
  ]) {
    const refusal = await engine.execute(
      randomUUID(),
      { ...question, ...change },
      signal,
    );
    assert.equal(refusal.status, 400);
    assert.match(await refusal.text(), /gyblos_never_sent/);
  }
  assert.equal((await engine.execute('invalid', question, signal)).status, 400);
  const aborted = await engine.execute(
    randomUUID(),
    question,
    AbortSignal.abort(),
  );
  assert.match(await aborted.text(), /gyblos_never_sent/);
  assert.equal(sent, 0);
});

void test('merchant engine strips failures and requires coherent reported usage on JSON responses', async () => {
  const bad = [
    { ...answer, usage: null },
    { ...answer, usage: { ...usage, completion_tokens: -1 } },
    { ...answer, usage: { ...usage, prompt_tokens: 3.5 } },
    { ...answer, usage: { ...usage, total_tokens: 12 } },
    { ...answer, usage: { prompt_tokens: 1, completion_tokens: 51 } },
    { ...answer, model: 'a-different-model' },
    { ...answer, choices: [] },
    { ...answer, choices: [choice, choice] },
    { ...answer, error: { message: 'secret-canary' } },
  ];
  const responders = [
    ...bad.map((broken) => () => Response.json(broken)),
    () => new Response('secret-canary', { status: 401 }),
    () => new Response(null, { status: 302 }),
    () => {
      throw Error('secret-canary');
    },
  ];
  for (const responder of responders) {
    let calls = 0;
    const engine = createMerchantEngine(settings, async () => {
      calls++;
      return responder();
    });
    const result = await engine.execute(randomUUID(), question, signal);
    assert.equal(result.status, 502);
    assert.doesNotMatch(await result.text(), /canary|gyblos_never_sent/);
    assert.equal(calls, 1);
  }
});

void test('merchant SSE streams a partial answer, then accepts split UTF-8, authentic usage and DONE', async () => {
  let source: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(value) {
      source = value;
    },
  });
  const sent: Request[] = [];
  const engine = createMerchantEngine(settings, async (req) => {
    sent.push(req);
    return new Response(body, options);
  });
  const result = await engine.execute(randomUUID(), streamChat, signal);
  const request = sent[0];
  assert.ok(request);
  const input: unknown = await request.json();
  assert.ok(record(input));
  assert.deepEqual(input.stream_options, { include_usage: true });
  assert.equal(request.headers.has('authorization'), false);
  assert.equal(result.status, 200);
  const reader = result.body?.getReader();
  assert.ok(reader && source);
  source.enqueue(encoded.encode(': keepalive\r\n\r\n' + delta('Hello')));
  const first = await reader.read();
  assert.equal(first.done, false);
  const meter = new StreamMeter();
  assert.match(meter.add(new TextDecoder().decode(first.value)), /Hello/);
  const data = encoded.encode(delta('🌿') + finish + count + done);
  for (const byte of data) source.enqueue(Uint8Array.of(byte));
  source.close();
  let rest = '';
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    rest += meter.add(new TextDecoder().decode(part.value));
  }
  assert.match(rest, /🌿/u);
  assert.equal(meter.done, true);
  assert.deepEqual(meter.tokens, { input: 8, output: 3 });
});

void test('merchant SSE never confirms a broken, unmetered or inconsistent stream', async () => {
  const invalid = [
    delta('x') + done,
    delta('x') + finish + done,
    delta('x') + finish + count,
    delta('x') + count + done,
    delta('x') + finish + count + delta('unexpected') + done,
    delta('x') +
      finish +
      count +
      event({
        choices: [],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      }) +
      done,
    event({ error: { message: 'secret-canary' } }) + done,
  ];
  for (const text of invalid) {
    const engine = createMerchantEngine(
      settings,
      async () => new Response(text, options),
    );
    const result = await engine.execute(randomUUID(), streamChat, signal);
    await assert.rejects(result.text(), /upstream_interrupted/);
  }
});

void test('merchant engine returns only requested tool calls and validates streamed arguments', async () => {
  const call = {
    id: 'call_abc',
    type: 'function',
    function: { name: 'query', arguments: '{"id":1}' },
  };
  const tools = {
    role: 'assistant',
    content: null,
    tool_calls: [{ ...call, hidden: 'hidden-canary' }],
  };
  const withTools = { ...question, tools: [tool] };
  const response = {
    choices: [{ message: tools, index: 0, finish_reason: 'tool_calls' }],
    usage,
  };
  const once = createMerchantEngine(settings, async () =>
    Response.json(response),
  );
  const answerText = await (
    await once.execute(randomUUID(), withTools, signal)
  ).text();
  assert.match(answerText, /call_abc/);
  assert.doesNotMatch(answerText, /hidden-canary/);
  const uninvited = await once.execute(randomUUID(), question, signal);
  assert.equal(uninvited.status, 200);
  assert.doesNotMatch(await uninvited.text(), /call_abc|tool_calls/);
  const toolDelta = (data: unknown) =>
    event({ choices: [{ delta: { tool_calls: [data] }, index: 0 }] });
  const chunks =
    toolDelta({
      index: 0,
      id: 'call_abc',
      type: 'function',
      function: { name: 'query', arguments: '{"id":' },
    }) +
    toolDelta({
      index: 0,
      function: { arguments: '1}', secret: 'hidden-canary' },
    }) +
    event({
      choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
      usage,
    }) +
    done;
  const stream = createMerchantEngine(
    settings,
    async () => new Response(chunks, options),
  );
  const text = await (
    await stream.execute(randomUUID(), { ...withTools, stream: true }, signal)
  ).text();
  assert.match(text, /call_abc/);
  assert.match(text, /\[DONE\]/);
  assert.doesNotMatch(text, /hidden-canary/);
  const unsolicited = await stream.execute(randomUUID(), streamChat, signal);
  assert.equal(unsolicited.status, 200);
  assert.doesNotMatch(await unsolicited.text(), /call_abc|tool_calls/);
});

void test('usage can be reported during generation and repeated exactly at the end', async () => {
  const initial = { prompt_tokens: 8, completion_tokens: 1 };
  const start = event({
    choices: [{ delta: { content: 'hello' }, index: 0 }],
    usage: initial,
  });
  const end = event({
    choices: [{ delta: {}, index: 0, finish_reason: 'stop' }],
    usage,
  });
  const engine = createMerchantEngine(
    settings,
    async () => new Response(start + end + count + done, options),
  );
  const result = await engine.execute(randomUUID(), streamChat, signal);
  const text = await result.text();
  assert.equal(text.split('prompt_tokens').length, 2);
  assert.match(text, /\[DONE\]/);
});
void test('an upstream 429 or client-controlled error metadata cannot prove work was unsent', async () => {
  const engine = createMerchantEngine(settings, async () =>
    Response.json(
      { error: { code: 'private', gyblos_never_sent: true } },
      { status: 429 },
    ),
  );
  const result = await engine.execute(randomUUID(), question, signal);
  assert.equal(result.status, 429);
  assert.equal(result.headers.get('x-should-retry'), 'false');
  assert.doesNotMatch(await result.text(), /private|gyblos_never_sent/);
});
