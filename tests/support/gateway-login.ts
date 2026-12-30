import assert from 'node:assert/strict';
import type test from 'node:test';

import { BUYER_AUTH_KEYS, BUYER_AUTH_ORIGIN } from '@gyblos/config/buyer-auth';
import { buyer } from '@gyblos/gateway/host';

import { fixture, sessionCount } from './buyer-auth-worker';

export async function authorizeConnector(t: test.TestContext) {
  const issuer = fixture(t);
  issuer.state.id = 7;
  const previous = Object.getOwnPropertyDescriptor(BUYER_AUTH_KEYS, 0);
  assert.ok(previous);
  Object.defineProperty(BUYER_AUTH_KEYS, 0, {
    value: issuer.key,
    configurable: true,
  });
  t.after(() => {
    Object.defineProperty(BUYER_AUTH_KEYS, 0, previous);
  });
  const local = globalThis.fetch;
  t.mock.method(
    globalThis,
    'fetch',
    async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (url.origin === BUYER_AUTH_ORIGIN) {
        issuer.state.now = Date.now();
        return issuer.worker.fetch(request, issuer.bindings);
      }
      assert.equal(url.hostname, '127.0.0.1');
      assert.equal(url.protocol, 'http:');
      return local(request);
    },
  );
  const connector = await buyer(String(issuer.state.id), [], false);
  t.after(() => connector.close());
  return {
    run: connector.run,
    check: () => {
      assert.equal(issuer.state.calls, 3);
      assert.equal(sessionCount(issuer.database), 1);
    },
  };
}
