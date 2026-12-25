import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import test, { type TestContext } from 'node:test';

import { chatTurn } from '@gyblos/buyer/chat-cli-turn';
import { CHAT_ROUTES, PAID_BUYER } from '@gyblos/buyer/constants';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import type { FreeChatStreamExecutor } from '@gyblos/buyer/free-sse';
import { DEVNET, DEVNET_USDC, ROUTES } from '@gyblos/config';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import {
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';

import { batchDeferred } from './support/batch-deferred';
import { OPERATOR_TOKEN } from './support/buyer-http-auth';

const QUIET_MS = 240_000;
const SIGNAL = ':\n\n';
const IN_PROGRESS = 'response.in_progress';
const MODEL = 'synthetic';
const answered = {
  text: 'answer',
  usage: { inputTokens: 1, outputTokens: 1 },
  finishReason: ENGINE_DONE_REASONS.STOP,
};
const question = {
  model: MODEL,
  messages: [{ role: FREE_CHAT_ROLES.USER, content: 'hello' }],
  max_tokens: 10,
  stream: true,
};

async function buyer(t: TestContext, stream: FreeChatStreamExecutor) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const started = batchDeferred<void>();
  const server = await startFreeBuyerHttp(
    async () => answered,
    {
      selection: { modelId: MODEL, variant: null, quantization: null },
      maxTokens: 10,
    },
    {
      port: 0,
      requestMs: QUIET_MS * 10,
      token: OPERATOR_TOKEN,
      desktopPolicy: {
        network: DEVNET,
        mint: DEVNET_USDC,
        payer: '11111111111111111111111111111111',
        maxAtomic: '0',
      },
      stream: async (...args) => {
        started.resolve();
        return stream(...args);
      },
    },
  );
  t.after(() => server.close());
  async function ask(
    path: string,
    body: object = question,
    headers: Record<string, string> = {},
  ) {
    const url = new URL(path, server.url);
    const call = httpRequest(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${OPERATOR_TOKEN}`,
        ...headers,
      },
    });
    const seen = { status: 0, text: '' };
    const ended = batchDeferred<void>();
    call.on('response', (response: IncomingMessage) => {
      seen.status = response.statusCode ?? 0;
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => (seen.text += chunk));
      response.on('end', () => ended.resolve());
    });
    call.end(JSON.stringify(body));
    await started.promise;
    return { seen, ended: ended.promise, call };
  }
  const quiet = async (ms: number) => {
    t.mock.timers.tick(ms);
    for (let turn = 0; turn < 20; turn++)
      await new Promise((resolve) => setImmediate(resolve));
  };
  return { ask, quiet, server };
}
function held() {
  const finish = batchDeferred<void>();
  const stream: FreeChatStreamExecutor = async (_input, _signal, onDelta) => {
    await finish.promise;
    await onDelta(answered.text);
    return answered;
  };
  return { finish, stream };
}

for (const path of [ROUTES.inference, CHAT_ROUTES.messages])
  void test(`a silent answer sends an empty comment every 240 seconds on ${path}, and then the same answer`, async (t) => {
    const { finish, stream } = held();
    const { ask, quiet } = await buyer(t, stream);
    const { seen, ended } = await ask(path);
    await quiet(QUIET_MS - 1);
    assert.deepEqual(seen, { status: 0, text: '' });
    await quiet(1);
    assert.deepEqual(seen, { status: 200, text: SIGNAL });
    await quiet(QUIET_MS);
    assert.equal(seen.text, SIGNAL.repeat(2));
    finish.resolve();
    await ended;
    const events = seen.text.slice(SIGNAL.length * 2);
    assert.ok(!events.includes(SIGNAL));
    assert.match(events, /answer/u);
    if (path === CHAT_ROUTES.messages)
      assert.match(events, /^event: message_start\n/u);
    else assert.match(events, /"role":"assistant".*data: \[DONE\]\n\n$/su);
  });

void test('text restarts the 240 seconds, and a silence after it also sends the comment', async (t) => {
  const first = batchDeferred<void>();
  const finish = batchDeferred<void>();
  const { ask, quiet } = await buyer(t, async (_input, _signal, onDelta) => {
    await first.promise;
    await onDelta(answered.text);
    await finish.promise;
    return answered;
  });
  const { seen, ended } = await ask(ROUTES.inference);
  await quiet(QUIET_MS - 1);
  first.resolve();
  await quiet(0);
  await quiet(QUIET_MS - 1);
  assert.match(seen.text, /answer/u);
  assert.ok(!seen.text.includes(SIGNAL));
  await quiet(1);
  assert.ok(seen.text.endsWith(SIGNAL));
  finish.resolve();
  await ended;
  await quiet(QUIET_MS);
  assert.equal(seen.text.split(SIGNAL).length, 2);
});

void test('a failure after the comment is told inside the stream', async (t) => {
  const fail = batchDeferred<void>();
  const { ask, quiet } = await buyer(t, async () => {
    await fail.promise;
    throw new Error('synthetic failure');
  });
  const { seen, ended } = await ask(ROUTES.inference);
  await quiet(QUIET_MS);
  fail.resolve();
  await ended;
  assert.equal(seen.status, 200);
  assert.match(seen.text, /^:\n\ndata: \{"error":\{.*\}\}\n\n$/su);
});

void test('a client that leaves stops the comments', async (t) => {
  const { finish, stream } = held();
  const { ask, quiet } = await buyer(t, stream);
  const { seen, call } = await ask(ROUTES.inference);
  await quiet(QUIET_MS);
  const closed = once(call, 'close');
  call.destroy();
  await closed;
  await quiet(QUIET_MS * 2);
  finish.resolve();
  assert.equal(seen.text, SIGNAL);
});

const responses = { model: MODEL, input: 'hello', stream: true };
const responseEvents = (text: string) =>
  text
    .split('\n\n')
    .filter(Boolean)
    .map((frame) => JSON.parse(frame.split('\ndata: ')[1] ?? 'null'));

void test('a Responses stream that has not begun stays silent, so an error keeps its status', async (t) => {
  const { finish, stream } = held();
  const { ask, quiet } = await buyer(t, stream);
  const { seen, ended } = await ask(CHAT_ROUTES.responses, responses);
  await quiet(QUIET_MS * 3);
  assert.deepEqual(seen, { status: 0, text: '' });
  finish.resolve();
  await ended;
  assert.equal(seen.status, 200);
  assert.ok(!seen.text.includes(SIGNAL));
  assert.ok(!seen.text.includes(IN_PROGRESS));
});

for (const reasoning of [false, true])
  void test(`a Responses stream that goes silent after its ${reasoning ? 'reasoning' : 'text'} repeats response.in_progress every 240 seconds`, async (t) => {
    const finish = batchDeferred<void>();
    const result = {
      ...answered,
      ...(reasoning && { text: '', reasoning: answered.text }),
      toolCalls: [{ id: 'call_1', name: 'shell', arguments: '{}' }],
    };
    const { ask, quiet } = await buyer(t, async (_input, _signal, onDelta) => {
      await onDelta(answered.text, undefined, reasoning);
      await finish.promise;
      return result;
    });
    const { seen, ended } = await ask(CHAT_ROUTES.responses, responses);
    const waits = () => seen.text.split(`event: ${IN_PROGRESS}\n`).length - 1;
    await quiet(0);
    assert.match(seen.text, /answer/u);
    await quiet(QUIET_MS - 1);
    assert.equal(waits(), 0);
    await quiet(1);
    assert.equal(waits(), 1);
    await quiet(QUIET_MS);
    assert.equal(waits(), 2);
    finish.resolve();
    await ended;
    const events = responseEvents(seen.text);
    assert.deepEqual(
      events.map((event) => event.sequence_number),
      events.map((_event, index) => index),
    );
    const [created] = events;
    assert.equal(created.type, 'response.created');
    for (const event of events.filter(({ type }) => type === IN_PROGRESS))
      assert.deepEqual(event.response, created.response);
    const last = events.at(-1);
    assert.equal(last.type, 'response.completed');
    assert.equal(last.response.usage.output_tokens, 1);
    assert.equal(last.response.output.at(-1).call_id, 'call_1');
    assert.ok(!seen.text.includes(SIGNAL));
  });

void test('the paid chat of the terminal does not get the comment', async (t) => {
  const { finish, stream } = held();
  const { ask, quiet } = await buyer(t, stream);
  const { seen, ended } = await ask(ROUTES.inference, question, {
    [PAID_BUYER.observationHeader]: PAID_BUYER.observationValue,
  });
  await quiet(QUIET_MS * 2);
  assert.deepEqual(seen, { status: 0, text: '' });
  finish.resolve();
  await ended;
});

void test('the chat of the app does not get the comment', async (t) => {
  const { finish, stream } = held();
  const { ask, quiet } = await buyer(t, stream);
  const { seen, ended } = await ask(BUYER_API.CHAT_PATH);
  await quiet(QUIET_MS * 2);
  assert.deepEqual(seen, { status: 0, text: '' });
  finish.resolve();
  await ended;
  assert.equal(seen.status, 200);
  assert.ok(!seen.text.includes(SIGNAL));
});

void test('the free chat of the terminal reads past the comment', async () => {
  const frames = [
    { choices: [{ delta: { content: 'Hello' }, finish_reason: null }] },
    {
      choices: [{ delta: {}, finish_reason: ENGINE_DONE_REASONS.STOP }],
      usage: { prompt_tokens: 2, completion_tokens: 3 },
    },
  ].map((frame) => `data: ${JSON.stringify(frame)}\n\n`);
  let written = '';
  const result = await chatTurn(
    {
      model: MODEL,
      maxTokens: 10,
      prompt: 'hello',
      paid: false,
      write: (text) => (written += text),
    },
    async () =>
      new Response(`${SIGNAL}${frames.join(SIGNAL)}data: [DONE]\n\n`, {
        headers: { 'content-type': 'text/event-stream' },
      }),
  );
  assert.equal(result.status, 'complete');
  assert.equal(written, 'Hello');
});
