// Exercises the local compatibility endpoint with a synthetic executor and no inference/payment services.
import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { request as httpRequest } from 'node:http';
import test from 'node:test';

import {
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';

import { OPERATOR_TOKEN, operatorFetch } from './support/buyer-http-auth';

const JSON_HEADERS = { 'content-type': 'application/json' };

void test('free HTTP returns a complete completion and refuses unsupported input before execution', async () => {
  const api = await import('@gyblos/buyer/free-http');
  let calls = 0;
  const server = await api.startFreeBuyerHttp(
    async () => {
      calls++;
      return {
        text: 'answer',
        usage: { inputTokens: 4, outputTokens: 2 },
        finishReason: ENGINE_DONE_REASONS.STOP,
      };
    },
    {
      selection: { modelId: 'synthetic', variant: null, quantization: null },
      maxTokens: 10,
    },
    { port: 0, token: OPERATOR_TOKEN },
  );
  try {
    const body = {
      model: 'synthetic',
      messages: [{ role: FREE_CHAT_ROLES.USER, content: 'hello' }],
    };
    const response = await operatorFetch(server.url, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 200);
    const value = await response.json();
    assert.equal(value.choices[0].message.content, 'answer');
    assert.deepEqual(value.usage, {
      prompt_tokens: 4,
      completion_tokens: 2,
      total_tokens: 6,
    });
    const rejected = await operatorFetch(server.url, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ ...body, stream: true }),
    });
    assert.equal(rejected.status, 400);
    assert.equal(calls, 1);
    const wrongHost = await new Promise<number>((resolve, reject) => {
      const request = httpRequest(
        server.url,
        {
          method: 'POST',
          headers: {
            host: 'evil.example',
            authorization: `Bearer ${OPERATOR_TOKEN}`,
          },
        },
        (response) => {
          response.resume();
          resolve(response.statusCode!);
        },
      );
      request.on('error', reject);
      request.end(JSON.stringify(body));
    });
    assert.notEqual(wrongHost, 200);
    assert.equal(calls, 1);
  } finally {
    await server.close();
  }
});

const realTimeout = setTimeout;
function countArrivals() {
  const requests = channel('http.server.request.start');
  let arrived = 0;
  const arrival = () => void arrived++;
  const settle = () => new Promise((resolve) => realTimeout(resolve, 15));
  requests.subscribe(arrival);
  return {
    close: () => requests.unsubscribe(arrival),
    async reach(count: number) {
      while (arrived < count) await settle();
      await settle();
    },
  };
}

void test('free HTTP cancellation reaches execution and admission rejects excess active requests', async () => {
  const api = await import('@gyblos/buyer/free-http');
  const { BUYER_LIMITS } = await import('@gyblos/config');
  const { FreeClientError } =
    await import('@gyblos/transport-iroh/free-client');
  const { FREE_EXECUTION_CODES } = await import('@gyblos/protocol/constants');
  let calls = 0;
  let cancellations = 0;
  const { BUYER_HTTP_DIAGNOSTICS } = await import('@gyblos/buyer/constants');
  const { QUESTION_LINE } = await import('@gyblos/buyer/question-line');
  const queueLength = QUESTION_LINE.maxHeldPerKey - BUYER_LIMITS.maxConcurrent;
  const arrivals = countArrivals();
  let left = 0;
  let notifyDisconnect = () => {};
  const disconnected = new Promise<void>((resolve) => {
    notifyDisconnect = resolve;
  });
  const server = await api.startFreeBuyerHttp(
    async (_input, signal) => {
      calls++;
      await new Promise<void>((resolve) =>
        signal.addEventListener(
          'abort',
          () => {
            cancellations++;
            resolve();
          },
          { once: true },
        ),
      );
      throw new FreeClientError(FREE_EXECUTION_CODES.CANCELLED, true);
    },
    {
      selection: { modelId: 'synthetic', variant: null, quantization: null },
      maxTokens: 10,
    },
    {
      port: 0,
      token: OPERATOR_TOKEN,
      diagnostics: (record) => {
        if (record.code !== BUYER_HTTP_DIAGNOSTICS.codes.CLOSED) return;
        if (++left === queueLength - 1) notifyDisconnect();
      },
    },
  );
  const controllers = Array.from(
    { length: BUYER_LIMITS.maxConcurrent },
    () => new AbortController(),
  );
  const body = JSON.stringify({
    model: 'synthetic',
    messages: [{ role: FREE_CHAT_ROLES.USER, content: 'hello' }],
  });
  const pending = controllers.map((controller) =>
    operatorFetch(server.url, {
      method: 'POST',
      headers: JSON_HEADERS,
      body,
      signal: controller.signal,
    }).catch(() => undefined),
  );
  try {
    for (let tick = 0; calls < controllers.length && tick < 100; tick++)
      await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(calls, controllers.length);
    const waiters = Array.from(
      { length: queueLength },
      () => new AbortController(),
    );
    const queued = waiters.map((controller) =>
      operatorFetch(server.url, {
        method: 'POST',
        headers: JSON_HEADERS,
        body,
        signal: controller.signal,
      }).catch(() => undefined),
    );
    await arrivals.reach(QUESTION_LINE.maxHeldPerKey);
    const refused = await operatorFetch(server.url, {
      method: 'POST',
      headers: JSON_HEADERS,
      body,
    });
    assert.equal(refused.status, 429);
    assert.equal(refused.headers.get('retry-after'), '1');
    assert.equal(calls, controllers.length);
    const [next, ...others] = waiters;
    for (const waiter of others) waiter.abort();
    await disconnected;
    controllers[0]!.abort();
    for (let tick = 0; calls < controllers.length + 1 && tick < 100; tick++)
      await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(calls, controllers.length + 1);
    next!.abort();
    for (const controller of controllers) controller.abort();
    await Promise.all([...pending, ...queued]);
    for (
      let tick = 0;
      cancellations < controllers.length + 1 && tick < 100;
      tick++
    )
      await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(cancellations, controllers.length + 1);
  } finally {
    for (const controller of controllers) controller.abort();
    arrivals.close();
    await server.close();
  }
});

void test('an authenticated Responses call expiring in the admission queue is a retryable unsent 504', async (t) => {
  const { startFreeBuyerHttp } = await import('@gyblos/buyer/free-http');
  const { FREE_BUYER, PAID_BUYER } = await import('@gyblos/buyer/constants');
  const { BUYER_API } = await import('@gyblos/protocol/buyer-api');
  const { QUESTION_LINE } = await import('@gyblos/buyer/question-line');
  const { batchDeferred } = await import('./support/batch-deferred');
  const arrivals = countArrivals();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const started = batchDeferred<void>();
  const finish = batchDeferred<void>();
  let calls = 0;
  const token = 'T'.repeat(PAID_BUYER.tokenChars);
  const host = await startFreeBuyerHttp(
    async () => {
      calls++;
      started.resolve();
      await finish.promise;
      return {
        text: 'done',
        usage: { inputTokens: 1, outputTokens: 1 },
        finishReason: ENGINE_DONE_REASONS.STOP,
      };
    },
    {
      selection: { modelId: 'synthetic', variant: null, quantization: null },
      maxTokens: 10,
      parallel: 1,
    },
    { port: 0, requestMs: 250, token },
  );
  t.after(async () => {
    finish.resolve();
    arrivals.close();
    await host.close();
  });
  const send = () =>
    fetch(new URL('/v1/responses', host.url), {
      method: 'POST',
      headers: { ...JSON_HEADERS, authorization: 'Bearer ' + token },
      body: JSON.stringify({
        model: 'synthetic',
        input: 'hello',
        max_output_tokens: 5,
      }),
    });
  const running = send();
  await started.promise;
  const waiting = send();
  await arrivals.reach(2);
  t.mock.timers.tick(QUESTION_LINE.waitMs);
  const queued = await waiting;
  assert.equal(queued.status, 504);
  assert.equal((await queued.json()).error[BUYER_API.NEVER_SENT_FIELD], true);
  assert.equal(queued.headers.get(FREE_BUYER.noRetryHeader), null);
  assert.equal(calls, 1);
  const active = await running;
  assert.equal(active.status, 400);
});
