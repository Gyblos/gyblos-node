import assert from 'node:assert/strict';
import test from 'node:test';

import { REGISTRATION_STATUS } from '@gyblos/discovery-index/constants';

import {
  expectError,
  INDEX_ORIGIN,
  indexNode,
} from './support/discovery-index-fixture';
import {
  ASSET,
  CHAIN_OWNER,
  enrollmentHarness,
  STORE_KINDS,
} from './support/registration-fixture';

for (const kind of STORE_KINDS)
  void test(`registration store (${kind}): admit is idempotent and a revoked NodeId stays revoked`, async (context) => {
    const harness = await enrollmentHarness(kind);
    if (!harness) return context.skip('node:sqlite unavailable');
    const store = harness.registrations;
    const admission = (nodeId: string) => ({
      nodeId,
      owner: CHAIN_OWNER,
      asset: ASSET,
      country: null,
      now: harness.clock.now,
    });
    const first = indexNode().nodeId;
    assert.equal(await store.status(first), null);
    assert.equal(await store.admit(admission(first)), 'registered');
    assert.equal(await store.admit(admission(first)), 'already-active');
    assert.equal(await store.active(first), true);
    assert.equal(await store.status(first), REGISTRATION_STATUS.ACTIVE);
    harness.setStatus(first, REGISTRATION_STATUS.REVOKED);
    assert.equal(await store.admit(admission(first)), 'revoked');
    assert.equal(await store.active(first), false);
    assert.equal(await store.status(first), REGISTRATION_STATUS.REVOKED);
  });

void test('the Worker maps the RPC secret and asks for manual redirects, which Workers supports', async () => {
  const { edgeFetch, createWorker } =
    await import('@gyblos/discovery-index/worker');
  const seen: RequestInit[] = [];
  const recorder = (async (_url: string, init: RequestInit) => {
    seen.push(init);
    return new Response('{}');
  }) as typeof fetch;
  await edgeFetch(recorder)('https://rpc.example.com/v2/key', {
    redirect: 'error',
    method: 'POST',
  });
  await edgeFetch(recorder)('https://rpc.example.com/v2/key', {
    method: 'POST',
  });
  assert.deepEqual(
    seen.map((init) => [init.redirect, init.method]),
    [
      ['manual', 'POST'],
      [undefined, 'POST'],
    ],
  );
  // A URL the reader refuses (a query string may carry a key) leaves the route at 503.
  const { allLimiters } = await import('./support/discovery-index-fixture');
  const { createSqliteD1 } = await import('./support/d1-sqlite');
  const db = await createSqliteD1();
  if (!db) return;
  const response = await createWorker().fetch(
    new Request(`${INDEX_ORIGIN}/v1/registrations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodeId: 'ab'.repeat(32) }),
    }),
    {
      DISCOVERY_DB: db,
      ...allLimiters(),
      DISCOVERY_SOLANA_RPC_URL: 'https://rpc.example.com/?api-key=secret',
    },
  );
  await expectError(response, 503, 'DISCOVERY_UNAVAILABLE');
});
