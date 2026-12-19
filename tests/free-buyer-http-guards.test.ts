// Exercises the free endpoint's HTTP guards: browser reachability, body size, deadline and retry
// signals for clients. Synthetic executors only; no inference, transport or payment services.
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import test from 'node:test';

import {
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';

import { OPERATOR_TOKEN, operatorFetch } from './support/buyer-http-auth';

const JSON_HEADERS = { 'content-type': 'application/json' };
const SETTINGS = {
  selection: { modelId: 'synthetic', variant: null, quantization: null },
  maxTokens: 10,
};
const CHAT_BODY = {
  model: 'synthetic',
  messages: [{ role: FREE_CHAT_ROLES.USER, content: 'hello' }],
};
const CHAT = JSON.stringify(CHAT_BODY);
const ANSWER = {
  text: 'answer',
  usage: { inputTokens: 4, outputTokens: 2 },
  finishReason: ENGINE_DONE_REASONS.STOP,
};

void test('free HTTP refuses browser-reachable requests (Origin, non-JSON content type) before execution', async () => {
  const api = await import('@gyblos/buyer/free-http');
  let calls = 0;
  const server = await api.startFreeBuyerHttp(
    async () => {
      calls++;
      return ANSWER;
    },
    SETTINGS,
    { port: 0, token: OPERATOR_TOKEN },
  );
  try {
    // fetch sends a string body as text/plain when no type is given.
    const browserReachable: Record<string, string>[] = [
      { ...JSON_HEADERS, origin: 'https://evil.example' },
      { ...JSON_HEADERS, origin: 'null' },
      { 'content-type': 'text/plain;charset=UTF-8' },
      { 'content-type': 'application/x-www-form-urlencoded' },
      {},
    ];
    for (const headers of browserReachable) {
      const response = await operatorFetch(server.url, {
        method: 'POST',
        headers,
        body: CHAT,
      });
      assert.equal(response.status, 400, JSON.stringify(headers));
      await response.body?.cancel();
    }
    assert.equal(calls, 0);
    const accepted = await operatorFetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: CHAT,
    });
    assert.equal(accepted.status, 200);
    assert.equal(calls, 1);
  } finally {
    await server.close();
  }
});

void test('free HTTP refuses a declared oversize body at once without holding an admission slot', async () => {
  const api = await import('@gyblos/buyer/free-http');
  const { TRANSPORT_LIMITS } = await import('@gyblos/config');
  const { FREE_EXECUTION } = await import('@gyblos/protocol/constants');
  let calls = 0;
  const server = await api.startFreeBuyerHttp(
    async () => {
      calls++;
      return ANSWER;
    },
    SETTINGS,
    { port: 0, token: OPERATOR_TOKEN },
  );
  const stalled: ReturnType<typeof httpRequest>[] = [];
  try {
    const statuses = await Promise.all(
      Array.from(
        { length: TRANSPORT_LIMITS.maxConcurrent + 1 },
        () =>
          new Promise<number>((resolve, reject) => {
            const request = httpRequest(
              server.url,
              {
                method: 'POST',
                headers: {
                  ...JSON_HEADERS,
                  authorization: `Bearer ${OPERATOR_TOKEN}`,
                  'content-length': String(FREE_EXECUTION.requestBytes + 1),
                },
              },
              (response) => {
                response.resume();
                resolve(response.statusCode!);
              },
            );
            request.on('error', reject);
            request.flushHeaders();
            stalled.push(request);
            setTimeout(() => reject(new Error('no early reply')), 2000);
          }),
      ),
    );
    for (const status of statuses) assert.equal(status, 413);
    const accepted = await operatorFetch(server.url, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: CHAT,
    });
    assert.equal(accepted.status, 200);
    assert.equal(calls, 1);
  } finally {
    for (const request of stalled) request.destroy();
    await server.close();
  }
});

void test('free HTTP tells clients never to retry a possibly sent prompt; caller limits are 4xx', async () => {
  const api = await import('@gyblos/buyer/free-http');
  const { FreeClientError } =
    await import('@gyblos/transport-iroh/free-client');
  const { FreeExecutionError } =
    await import('@gyblos/protocol/free-execution');
  const { FREE_EXECUTION_CODES } = await import('@gyblos/protocol/constants');
  const cases: [unknown, number, string | null][] = [
    // Possibly sent: a standard OpenAI client would otherwise retry 5xx and resend the prompt.
    [new FreeClientError(FREE_EXECUTION_CODES.TIMEOUT, true), 503, 'false'],
    [new FreeClientError(FREE_EXECUTION_CODES.INTERNAL, true), 503, 'false'],
    [
      new FreeClientError(FREE_EXECUTION_CODES.DAILY_CAP, true, true),
      503,
      'false',
    ],
    [new FreeExecutionError(FREE_EXECUTION_CODES.BUSY, true), 503, 'false'],
    [new FreeExecutionError(FREE_EXECUTION_CODES.LIMIT, true), 400, 'false'],
    [new Error('unknown'), 500, 'false'],
    // Never sent: the request can be retried as is, or is the caller's fault.
    [new FreeExecutionError(FREE_EXECUTION_CODES.LIMIT), 400, 'false'],
    [new FreeClientError(FREE_EXECUTION_CODES.ENGINE, false), 503, null],
  ];
  for (const [error, status, retry] of cases) {
    const server = await api.startFreeBuyerHttp(
      async () => {
        throw error;
      },
      SETTINGS,
      { port: 0, token: OPERATOR_TOKEN },
    );
    try {
      const response = await operatorFetch(server.url, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: CHAT,
      });
      const label = `${(error as Error).name}:${(error as Error).message}`;
      assert.equal(response.status, status, label);
      assert.equal(response.headers.get('x-should-retry'), retry, label);
      const value = await response.json();
      assert.equal(value.error.param, null, label);
    } finally {
      await server.close();
    }
  }
});

void test('free HTTP answers its own deadline with 504 and no-retry instead of a socket reset', async () => {
  const api = await import('@gyblos/buyer/free-http');
  const { FreeClientError } =
    await import('@gyblos/transport-iroh/free-client');
  const { FREE_EXECUTION_CODES } = await import('@gyblos/protocol/constants');
  const { FreeBuyerError } = await import('@gyblos/buyer/free-chat');
  const { FREE_BUYER_CODES } = await import('@gyblos/buyer/constants');
  let cancelled = 0;
  const server = await api.startFreeBuyerHttp(
    async (_input, signal) => {
      // Behaves as if the prompt was written before the deadline.
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      );
      cancelled++;
      throw new FreeClientError(FREE_EXECUTION_CODES.CANCELLED, true);
    },
    SETTINGS,
    { port: 0, token: OPERATOR_TOKEN, requestMs: 100 },
  );
  try {
    const response = await operatorFetch(server.url, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: CHAT,
    });
    assert.equal(response.status, 504);
    assert.equal(response.headers.get('x-should-retry'), 'false');
    assert.equal((await response.json()).error.code, 'FREE_BUYER_TIMEOUT');
    assert.equal(cancelled, 1);
    const unavailable = await api.startFreeBuyerHttp(
      async () => {
        throw new FreeBuyerError(FREE_BUYER_CODES.UNAVAILABLE);
      },
      SETTINGS,
      { port: 0, token: OPERATOR_TOKEN },
    );
    try {
      const retryable = await operatorFetch(unavailable.url, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: CHAT,
      });
      assert.equal(retryable.status, 503);
      assert.equal(retryable.headers.get('x-should-retry'), null);
      await retryable.body?.cancel();
    } finally {
      await unavailable.close();
    }
  } finally {
    await server.close();
  }
});

void test('free HTTP frees the admission slot when the deadline hits a stalled body upload', async () => {
  const api = await import('@gyblos/buyer/free-http');
  const { TRANSPORT_LIMITS } = await import('@gyblos/config');
  const server = await api.startFreeBuyerHttp(async () => ANSWER, SETTINGS, {
    port: 0,
    token: OPERATOR_TOKEN,
    requestMs: 100,
  });
  const stalled: ReturnType<typeof httpRequest>[] = [];
  try {
    const statuses = await Promise.all(
      Array.from(
        { length: TRANSPORT_LIMITS.maxConcurrent },
        () =>
          new Promise<number>((resolve, reject) => {
            const request = httpRequest(
              server.url,
              {
                method: 'POST',
                headers: {
                  ...JSON_HEADERS,
                  authorization: `Bearer ${OPERATOR_TOKEN}`,
                  'content-length': '500',
                },
              },
              (response) => {
                response.resume();
                resolve(response.statusCode!);
              },
            );
            request.on('error', () => undefined);
            request.write('{"model":');
            stalled.push(request);
            setTimeout(() => reject(new Error('no deadline reply')), 2000);
          }),
      ),
    );
    for (const status of statuses) assert.equal(status, 504);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const after = await Promise.all(
      Array.from({ length: TRANSPORT_LIMITS.maxConcurrent }, () =>
        operatorFetch(server.url, {
          method: 'POST',
          headers: JSON_HEADERS,
          body: CHAT,
        }),
      ),
    );
    assert.deepEqual(
      after.map((response) => response.status),
      after.map(() => 200),
    );
  } finally {
    for (const request of stalled) request.destroy();
    await server.close();
  }
});

void test('free HTTP reports why a seller could not continue, without retry', async () => {
  const api = await import('@gyblos/buyer/free-http');
  const { FreeClientError } =
    await import('@gyblos/transport-iroh/free-client');
  const { FREE_EXECUTION_CODES, FREE_EXECUTION_STOP_REASONS } =
    await import('@gyblos/protocol/constants');
  const server = await api.startFreeBuyerHttp(
    async () => {
      throw new FreeClientError(
        FREE_EXECUTION_CODES.SELLER_CANNOT_CONTINUE,
        true,
        true,
        { reason: FREE_EXECUTION_STOP_REASONS.QUOTA_EXHAUSTED },
      );
    },
    SETTINGS,
    { port: 0, token: OPERATOR_TOKEN },
  );
  try {
    const response = await operatorFetch(server.url, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: CHAT,
    });
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('x-should-retry'), 'false');
    assert.deepEqual(await response.json(), {
      error: {
        message: 'The seller could not continue the answer.',
        gyblos_never_sent: false,
        type: 'gyblos_error',
        param: null,
        code: FREE_EXECUTION_CODES.SELLER_CANNOT_CONTINUE,
        reason: FREE_EXECUTION_STOP_REASONS.QUOTA_EXHAUSTED,
      },
    });
  } finally {
    await server.close();
  }
});

void test('missing operator configuration never grants callers ownership', async () => {
  const { startFreeBuyerHttp } = await import('@gyblos/buyer/free-http');
  let calls = 0;
  const server = await startFreeBuyerHttp(
    async () => {
      calls++;
      return ANSWER;
    },
    SETTINGS,
    { port: 0 },
  );
  try {
    for (const stream of [false, true]) {
      const response = await fetch(server.url, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ ...CHAT_BODY, stream }),
      });
      assert.equal(response.status, 401);
      assert.equal(response.headers.get('www-authenticate'), 'Bearer');
      await response.body?.cancel();
    }
    assert.equal(calls, 0);
  } finally {
    await server.close();
  }
});
