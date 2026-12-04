import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { ManagedGateway } from '@gyblos/desktop/gateway-managed';
import { GATEWAY_SIDECAR } from '@gyblos/protocol/buyer-api';

class Worker extends EventEmitter {
  sent: unknown[] = [];
  killed = 0;
  postMessage(message: unknown) {
    this.sent.push(message);
  }
  kill() {
    this.killed++;
  }
}
void test('managed gateway cannot start twice and stops with a handshake before exit', async () => {
  const worker = new Worker();
  let disconnected = 0;
  const gateway = new ManagedGateway(
    () => worker,
    () => {
      disconnected++;
    },
  );
  const opening = gateway.start('/tmp/synthetic-gateway-home');
  await assert.rejects(() => gateway.start('/tmp/another-home'));
  worker.emit('spawn');
  worker.emit('message', {
    kind: GATEWAY_SIDECAR.READY,
    url: 'http://127.0.0.1:4040',
    port: 4040,
  });
  const connection = await opening;
  assert.equal(connection.url, 'http://127.0.0.1:4040');
  assert.equal(connection.port, 4040);
  assert.equal(gateway.status().state, 'running');
  let closed = false;
  const closing = gateway.close().then(() => {
    closed = true;
  });
  await Promise.resolve();
  assert.equal(closed, false);
  assert.deepEqual(worker.sent, [GATEWAY_SIDECAR.STOP]);
  worker.emit('exit', 0);
  await closing;
  assert.equal(disconnected, 1);
  assert.equal(gateway.status().state, 'stopped');
  await assert.rejects(() => gateway.start('/tmp/another-home'));
});
void test('malformed ready messages fail and kill the utility without restarting it', async () => {
  const worker = new Worker();
  const gateway = new ManagedGateway(
    () => worker,
    () => {},
  );
  const opening = gateway.start('/tmp/synthetic-gateway-home');
  const rejected = assert.rejects(opening);
  worker.emit('message', { kind: GATEWAY_SIDECAR.READY, url: 'missing-port' });
  await rejected;
  assert.equal(worker.killed, 1);
  assert.equal(gateway.status().state, 'failed');
  worker.emit('exit', 1);
  await assert.rejects(() => gateway.start('/tmp/another-home'));
});
void test('a sidecar error kind carries the startup code and never auto-restarts', async () => {
  const worker = new Worker();
  let disconnected = 0;
  const gateway = new ManagedGateway(
    () => worker,
    () => {
      disconnected++;
    },
  );
  const opening = gateway.start('/tmp/synthetic-gateway-home');
  const rejected = assert.rejects(opening, /UPSTREAM_ABSENT/);
  worker.emit('message', {
    kind: GATEWAY_SIDECAR.ERROR,
    code: 'UPSTREAM_ABSENT',
  });
  await rejected;
  assert.equal(worker.killed, 1);
  worker.emit('exit', 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(disconnected, 1);
});
void test('stopping during startup ignores a late ready message', async () => {
  const worker = new Worker();
  const gateway = new ManagedGateway(
    () => worker,
    () => {},
  );
  const opening = gateway.start('/tmp/synthetic-gateway-home');
  const rejected = assert.rejects(opening);
  const closing = gateway.close();
  worker.emit('spawn');
  worker.emit('message', {
    kind: GATEWAY_SIDECAR.READY,
    url: 'http://127.0.0.1:4040',
    port: 4040,
  });
  worker.emit('exit', 0);
  await rejected;
  await closing;
  assert.deepEqual(worker.sent, [GATEWAY_SIDECAR.STOP]);
});
void test('start deadline failure kills the utility', async () => {
  const worker = new Worker();
  const gateway = new ManagedGateway(
    () => worker,
    () => {},
    25,
    25,
  );
  const opening = gateway.start('/tmp/synthetic-gateway-home');
  await assert.rejects(opening);
  assert.equal(worker.killed, 1);
  worker.emit('exit', 1);
});
