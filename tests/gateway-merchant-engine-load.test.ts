import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { createMerchantEngine } from '@gyblos/gateway/merchant-engine';
import { StreamMeter } from '@gyblos/gateway/usage';

const settings = {
  endpoint: 'https://engine.example/v1/chat/completions',
  model: 'qwen3-1.7b',
  upstreamModel: 'Qwen/Qwen3-1.7B',
  maxConcurrentRequests: 1,
};
const question = {
  model: settings.model,
  messages: [{ role: 'user', content: 'one' }],
};
const streamChat = { ...question, stream: true };
const usage = { prompt_tokens: 3, completion_tokens: 1 };
const answer = {
  choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
  usage,
};
const signal = new AbortController().signal;
const options = { headers: { 'content-type': 'text/event-stream' } };
const encoded = new TextEncoder();
const event = (frame: unknown) => 'data: ' + JSON.stringify(frame) + '\n\n';
const delta = (content: string) => event({ choices: [{ delta: { content } }] });
const finish = event({ choices: [{ delta: {}, finish_reason: 'stop' }] });
const count = event({ choices: [], usage });
const done = 'data: [DONE]\n\n';

void test('merchant seller retains a busy slot through downstream cancellation and engine drain', async () => {
  let release = () => {};
  const drain = new Promise<void>((resolve) => {
    release = resolve;
  });
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    cancel: () => {
      cancelled = true;
      return drain;
    },
  });
  let calls = 0;
  const engine = createMerchantEngine(settings, async () =>
    ++calls === 1 ? new Response(body, options) : Response.json(answer),
  );
  const active = await engine.execute(randomUUID(), streamChat, signal);
  const cancel = active.body?.cancel();
  await delay(0);
  assert.equal(cancelled, true);
  const busy = await engine.execute(randomUUID(), question, signal);
  assert.equal(busy.status, 429);
  assert.match(await busy.text(), /gyblos_never_sent/);
  assert.equal(calls, 1);
  release();
  await cancel;
  await delay(0);
  assert.equal(
    (await engine.execute(randomUUID(), question, signal)).status,
    200,
  );
});

void test('merchant deadline cancels stalled headers but keeps the slot until the upstream settles', async () => {
  let release = () => {};
  const drain = new Promise<void>((resolve) => {
    release = resolve;
  });
  const sent: Request[] = [];
  const engine = createMerchantEngine(
    { ...settings, timeoutMs: 50 },
    async (req) => {
      sent.push(req);
      await drain;
      return Response.json(answer);
    },
  );
  const keepAlive = delay(200);
  const timeout = await engine.execute(randomUUID(), question, signal);
  assert.equal(timeout.status, 504);
  assert.equal(sent[0]?.signal.aborted, true);
  assert.equal(
    (await engine.execute(randomUUID(), question, signal)).status,
    429,
  );
  release();
  await keepAlive;
  assert.equal(
    (await engine.execute(randomUUID(), question, signal)).status,
    200,
  );
});

void test('merchant seller handles 200 independent streams and enforces its global cap', async () => {
  const open = new Map<string, ReadableStreamDefaultController<Uint8Array>>();
  const engine = createMerchantEngine(
    { ...settings, maxConcurrentRequests: 200 },
    async (req) => {
      const id = req.headers.get('x-request-id');
      assert.ok(id);
      return new Response(
        new ReadableStream<Uint8Array>({
          start(out) {
            open.set(id, out);
          },
        }),
        options,
      );
    },
  );
  const ids = Array.from({ length: 200 }, () => randomUUID());
  const responses = await Promise.all(
    ids.map((id) => engine.execute(id, streamChat, signal)),
  );
  assert.equal(open.size, 200);
  assert.equal(
    (await engine.execute(randomUUID(), streamChat, signal)).status,
    429,
  );
  const results = responses.map((res) => res.text());
  for (const [id, out] of Array.from(open).reverse()) {
    out.enqueue(encoded.encode(delta('result-' + id) + finish + count + done));
    out.close();
  }
  const texts = await Promise.all(results);
  for (const [index, id] of ids.entries()) {
    const text = texts[index];
    assert.ok(text);
    assert.ok(text.includes('result-' + id));
    assert.equal(new StreamMeter().add(text).includes('[DONE]'), true);
  }
});

void test('caller cancellation drains a stalled stream even when client has stopped reading', async () => {
  let stopped = false;
  const body = new ReadableStream<Uint8Array>({
    pull(out) {
      out.enqueue(encoded.encode(delta('partial')));
    },
    cancel() {
      stopped = true;
    },
  });
  const controller = new AbortController();
  const id = randomUUID();
  let calls = 0;
  const engine = createMerchantEngine(settings, async () =>
    ++calls === 1 ? new Response(body, options) : Response.json(answer),
  );
  const response = await engine.execute(id, streamChat, controller.signal);
  await delay(0);
  const same = await engine.execute(id, streamChat, signal);
  assert.equal(same.status, 429);
  assert.doesNotMatch(await same.text(), /gyblos_never_sent/);
  controller.abort();
  await delay(0);
  try {
    assert.equal(stopped, true);
    assert.equal(
      (await engine.execute(randomUUID(), question, signal)).status,
      200,
    );
    await assert.rejects(response.text(), /upstream_interrupted/);
  } finally {
    await response.body?.cancel().catch(() => {});
  }
});

void test('an aborted client cannot receive buffered terminal approval after cancellation', async () => {
  const controller = new AbortController();
  const engine = createMerchantEngine(
    settings,
    async () => new Response(delta('start') + finish + count + done, options),
  );
  const result = await engine.execute(
    randomUUID(),
    streamChat,
    controller.signal,
  );
  const reader = result.body?.getReader();
  assert.ok(reader);
  const first = await reader.read();
  assert.ok(!first.done);
  controller.abort();
  await assert.rejects(async () => {
    while (!(await reader.read()).done) continue;
  }, /upstream_interrupted/);
});
