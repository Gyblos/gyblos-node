import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { createMerchantEngine } from '@gyblos/gateway/merchant-engine';
import { AGENT_CHAT, ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';

import { batchDeferred } from '../support/batch-deferred';
import { benchmarkMessages, modelId, qwenBase } from './channel-qwen-engine';
import { ScaleDelivery, scaleSource } from './gateway-scale-engine';

const endpoint = 'https://unused.invalid/v1/chat/completions';
const chat = {
  model: modelId,
  messages: benchmarkMessages,
  temperature: 0,
  max_tokens: 8,
  stream: true,
  stream_options: { include_usage: true },
};
function request(id: string, signal?: AbortSignal, body = chat) {
  return new Request(endpoint, {
    method: 'POST',
    headers: { 'x-request-id': id, authorization: 'synthetic-only' },
    body: JSON.stringify(body),
    signal,
  });
}
function event(data: unknown) {
  return 'data: ' + JSON.stringify(data) + '\r\n\r\n';
}
function delta(content: string, finish_reason: string | null = null) {
  return event({
    choices: [{ delta: { content }, finish_reason }],
    usage: null,
  });
}
const counts = { prompt_tokens: 24, completion_tokens: 8, total_tokens: 32 };
function report(usage: unknown = counts) {
  return event({ choices: [], usage });
}
const start =
  ': preface\r\n\r\n' +
  delta('') +
  event({ choices: [{ delta: { reasoning_content: 'internal' } }] });
const first = start + delta('á');
const finish = delta('b') + delta('', ENGINE_DONE_REASONS.LENGTH);
const done = 'data: ' + AGENT_CHAT.STREAM_DONE + '\n\n';
const full = first + finish + report() + done;
const headers = { 'content-type': 'text/event-stream; charset=utf-8' };
function source(text: string) {
  return scaleSource(async () => new Response(text, { headers }), 2000);
}

void test('scale delivery compares all visible deltas, preserving UTF-8 and rejecting a truncated or substituted tail without logging it', () => {
  const terminal = delta('', ENGINE_DONE_REASONS.LENGTH);
  const tail = 'synthetic-content-canary';
  const encoder = new TextEncoder();
  function delivery(suffix: string, ending: string) {
    const visible = new ScaleDelivery();
    for (const byte of encoder.encode(first)) visible.add(Uint8Array.of(byte));
    assert.ok(visible.prefix === 'á');
    for (const byte of encoder.encode(suffix + ending))
      visible.add(Uint8Array.of(byte));
    visible.verify('á' + tail);
  }
  delivery(delta(tail), terminal + done);
  for (const [suffix, ending] of [
    ['', terminal + done],
    [delta('wrong-content-canary'), terminal + done],
    [delta(tail) + delta(tail), terminal + done],
    [delta(tail), done],
    [delta(tail), terminal],
    [delta(tail), terminal + done + delta(tail)],
  ] as const)
    assert.throws(() => delivery(suffix, ending), {
      message: 'Invalid scale engine stream',
    });
});

void test('scale lab preserves raw SSE and waits after the first visible delta, even when events arrive together', async () => {
  const release = batchDeferred<void>();
  let sent: Request | undefined;
  const engine = scaleSource(async (input) => {
    sent = input;
    return new Response(full, { headers });
  }, 2000);
  const response = await engine.send(request('one'), release.promise);
  assert.ok(sent);
  assert.equal(sent.url, qwenBase(false) + '/v1/chat/completions');
  assert.equal(sent.method, 'POST');
  assert.equal(sent.redirect, 'error');
  assert.equal(sent.headers.get('authorization'), null);
  assert.equal(sent.headers.get('x-request-id'), null);
  assert.equal(sent.headers.get('content-type'), 'application/json');
  assert.equal(await sent.text(), JSON.stringify(chat));
  const reader = response.body!.getReader();
  const prefix = await reader.read();
  assert.deepEqual(prefix.value, new TextEncoder().encode(first));
  assert.equal(engine.first.get('one'), 'á');
  let advanced = false;
  const next = reader.read().then((value) => {
    advanced = true;
    return value;
  });
  await setImmediate();
  assert.equal(advanced, false);
  assert.equal(engine.observations.size, 0);
  release.resolve();
  assert.deepEqual(
    (await next).value,
    new TextEncoder().encode(finish + report() + done),
  );
  assert.deepEqual(engine.observations.get('one'), {
    input: 24,
    output: 8,
    cached: null,
    first: 'á',
    text: 'áb',
  });
  assert.equal((await reader.read()).done, true);
});

void test('scale lab preserves split UTF-8 and distinguishes reported cache hits from an explicit zero', async () => {
  for (const cached of [0, 21]) {
    const text =
      first +
      finish +
      report({ ...counts, prompt_tokens_details: { cached_tokens: cached } }) +
      done;
    const engine = scaleSource(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(out) {
              for (const byte of new TextEncoder().encode(text))
                out.enqueue(Uint8Array.of(byte));
              out.close();
            },
          }),
          { headers },
        ),
      2000,
    );
    assert.equal(
      await (await engine.send(request('one'), Promise.resolve())).text(),
      text,
    );
    assert.deepEqual(engine.observations.get('one'), {
      input: 24,
      output: 8,
      cached,
      first: 'á',
      text: 'áb',
    });
  }
});

void test('scale lab passes real SSE structure through the merchant parser and isolates overlapping releases', async () => {
  const release = batchDeferred<void>();
  const engine = source(full);
  const id = randomUUID();
  const merchant = createMerchantEngine(
    {
      endpoint,
      model: modelId,
      upstreamModel: modelId,
      maxConcurrentRequests: 2,
    },
    (input) =>
      engine.send(
        input,
        input.headers.get('x-request-id') === id
          ? release.promise
          : Promise.resolve(),
      ),
  );
  const signal = new AbortController().signal;
  const paused = await merchant.execute(id, chat, signal);
  const other = randomUUID();
  const answer = await merchant.execute(other, chat, signal);
  assert.equal(answer.status, 200);
  assert.match(await answer.text(), /"completion_tokens":8/);
  assert.equal(engine.observations.has(other), true);
  assert.equal(engine.observations.has(id), false);
  release.resolve();
  assert.match(await paused.text(), /"prompt_tokens":24/);
  assert.equal(engine.observations.size, 2);
});

void test('scale lab rejects incomplete, misordered, duplicated and malformed usage without recording a charge', async () => {
  for (const text of [
    start + finish.slice(delta('b').length) + report() + done,
    first + finish + report(),
    first + finish + done,
    first + finish + report() + report() + done,
    first + report() + finish + done,
    first + finish + delta('x') + report() + done,
    first + finish + report() + done + delta('x'),
    full + done,
    first + finish + 'data: synthetic-canary\n\n' + done,
    ...[
      { prompt_tokens: 0 },
      { prompt_tokens: -1 },
      { completion_tokens: 0 },
      { completion_tokens: 9 },
      { completion_tokens: 1.5 },
      { total_tokens: 33 },
      { prompt_tokens_details: { cached_tokens: 25 } },
      { prompt_tokens_details: { cached_tokens: -1 } },
      { prompt_tokens_details: { cached_tokens: '0' } },
    ].map((bad) => first + finish + report({ ...counts, ...bad }) + done),
  ]) {
    const engine = source(text);
    const result = await engine.send(request('bad'), Promise.resolve());
    await assert.rejects(result.text(), {
      message: 'Invalid scale engine stream',
    });
    assert.equal(engine.observations.size, 0);
  }
});

void test('scale lab releases upstream reads on abort, cancellation or a bounded release timeout', async () => {
  for (const action of ['abort', 'cancel', 'timeout']) {
    let cancelled = false;
    const engine = scaleSource(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(out) {
              out.enqueue(new TextEncoder().encode(first));
            },
            cancel() {
              cancelled = true;
            },
          }),
          { headers },
        ),
      action === 'timeout' ? 10 : 2000,
    );
    const stop = new AbortController();
    const response = await engine.send(
      request('one', stop.signal),
      batchDeferred<void>().promise,
    );
    const reader = response.body!.getReader();
    assert.equal((await reader.read()).done, false);
    if (action === 'cancel') await reader.cancel();
    else {
      if (action === 'abort') stop.abort();
      await assert.rejects(reader.read(), {
        message: 'Invalid scale engine stream',
      });
    }
    assert.equal(cancelled, true);
    assert.equal(engine.observations.size, 0);
  }
});

void test('scale lab refuses repeated ids, unexpected payloads and non-SSE responses', async () => {
  let calls = 0;
  const engine = scaleSource(async () => {
    calls++;
    return new Response(full);
  }, 2000);
  await assert.rejects(
    engine.send(
      request('bad', undefined, { ...chat, max_tokens: 16 }),
      Promise.resolve(),
    ),
  );
  await assert.rejects(engine.send(request(''), Promise.resolve()));
  assert.equal(calls, 0);
  await assert.rejects(engine.send(request('one'), Promise.resolve()));
  await assert.rejects(engine.send(request('one'), Promise.resolve()));
  assert.equal(calls, 1);
});
