import assert from 'node:assert/strict';
import test from 'node:test';

import {
  RPC_PROXY_CODES as CODE,
  RPC_PROXY_URL,
} from '@gyblos/config/rpc-proxy';
import worker from '@gyblos/rpc-proxy/worker';

void test('a Worker whose provider URL is not https answers 503 and calls no provider', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({}),
  );
  const response = await worker.fetch(
    new Request(RPC_PROXY_URL, {
      method: 'POST',
      headers: { authorization: 'Bearer x' },
      body: '{}',
    }),
    {
      RPC_PROVIDER_URL: 'http://provider.example/key',
      RPC_DAILY_CAP: '10',
    },
  );
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: CODE.UNAVAILABLE });
  assert.equal(upstream.mock.callCount(), 0);
});
