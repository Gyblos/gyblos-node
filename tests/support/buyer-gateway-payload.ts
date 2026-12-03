import assert from 'node:assert/strict';
import { ClientRequest } from 'node:http';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';

import * as buyerCatalog from '@gyblos/buyer/constants';

import {
  gatewayListenerFixture as fixture,
  stallFinalWrite,
} from './buyer-gateway-listener';
import { gatewayLatch } from './buyer-gateway-upstream';

const size = Buffer.poolSize;
const key = 'gyb_' + 'D'.repeat(43);
void test('buyer completion releases dispatch capacity and permits drain with a pending final client write', async (t) => {
  const prior = { ...buyerCatalog.GATEWAY_LIMITS };
  Object.assign(buyerCatalog.GATEWAY_LIMITS, {
    keyInflight: 1,
    edgeInflight: 1,
    addressInflight: 1,
    bodyBytes: size,
  });
  t.after(() => {
    Object.assign(buyerCatalog.GATEWAY_LIMITS, prior);
  });
  const { gateway, upstream } = await fixture(t, 30000, {
    writeStallMs: 60000,
  });
  const stalled = stallFinalWrite(t, gateway.port);
  const closed = gatewayLatch<void>();
  let body: WeakRef<Buffer> | undefined;
  let storage: WeakRef<ArrayBufferLike> | undefined;
  const end = ClientRequest.prototype.end;
  ClientRequest.prototype.end = new Proxy(end, {
    apply(target, client: ClientRequest, args: unknown[]) {
      if (!body && client.path === '/v1/messages' && Buffer.isBuffer(args[0])) {
        body = new WeakRef(args[0]);
        storage = new WeakRef(args[0].buffer);
        client.once('close', closed.resolve);
      }
      return Reflect.apply(target, client, args);
    },
  });
  t.after(() => {
    ClientRequest.prototype.end = end;
  });
  const post = () =>
    fetch(gateway.url + '/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': key },
      body: 'a'.repeat(size),
    });
  const first = await post();
  assert.equal(first.status, 200);
  await closed.promise;
  assert.equal(stalled()?.destroyed, false);
  const second = await post();
  assert.equal(second.status, 200);
  await second.text();
  assert.equal(upstream.forwarded().length, 2);
  assert.ok(body && storage && globalThis.gc);
  for (let i = 0; i < 8; i++) {
    await nextTurn();
    globalThis.gc();
    if (!storage.deref() && !body.deref()) break;
  }
  assert.equal(stalled()?.destroyed, false);
  assert.equal(
    body.deref() === undefined,
    true,
    'completed request Buffer remains reachable',
  );
  assert.equal(
    storage.deref() === undefined,
    true,
    'completed request backing allocation remains reachable',
  );
  let forced = false;
  const watchdog = setTimeout(() => {
    forced = true;
    gateway.force();
  }, 1000);
  try {
    await gateway.close();
  } finally {
    clearTimeout(watchdog);
  }
  assert.equal(forced, false);
});
