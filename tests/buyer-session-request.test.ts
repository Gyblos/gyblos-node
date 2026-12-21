import assert from 'node:assert/strict';
import test from 'node:test';

import { sessionRequest } from '@gyblos/buyer/profile-login';
import {
  BUYER_AUTH_ERRORS as ERROR,
  BUYER_AUTH_ROUTES as ROUTE,
} from '@gyblos/protocol/buyer-auth';
import vector from '@gyblos/protocol/vectors/buyer-auth-v1.json' with { type: 'json' };

void test('sessionRequest reports network failures, timeouts and edge 5xx responses as transient', async (t) => {
  const { sessionRequest } = await import('@gyblos/buyer/profile-login');
  const request = sessionRequest('https://auth.example', vector.buyerNodeId);
  const replies: (() => Promise<Response>)[] = [
    async () => {
      throw new TypeError('fetch failed');
    },
    async () => {
      throw new DOMException('signal timed out', 'TimeoutError');
    },
    async () => new Response('<html>bad gateway</html>', { status: 502 }),
    async () =>
      new Response(JSON.stringify({ error: ERROR.RATE_LIMITED }), {
        status: 429,
      }),
  ];
  t.mock.method(globalThis, 'fetch', async () => {
    const reply = replies.shift();
    if (!reply) throw new Error('unexpected fetch');
    return reply();
  });
  const start = { buyerNodeId: vector.buyerNodeId };
  for (const code of [
    ERROR.UNAVAILABLE,
    ERROR.UNAVAILABLE,
    ERROR.UNAVAILABLE,
    ERROR.RATE_LIMITED,
  ]) {
    await assert.rejects(request(ROUTE.START, start), { message: code });
  }
});
