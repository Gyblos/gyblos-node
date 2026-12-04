import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { GATEWAY_REQUEST_BACKSTOP_MS } from '@gyblos/buyer/gateway-constants';
import {
  GATEWAY_MANAGED,
  ManagedGateway,
} from '@gyblos/desktop/gateway-managed';
import { GATEWAY_SIDECAR } from '@gyblos/protocol/buyer-api';

class Worker extends EventEmitter {
  sent: unknown[] = [];
  killed = 0;
  spawned = false;
  postMessage(message: unknown) {
    this.sent.push(message);
  }
  kill() {
    this.killed++;
    return this.spawned;
  }
  spawn() {
    this.spawned = true;
    this.emit('spawn');
  }
}
void test('the kill deadline outlasts the gateway request backstop plus teardown', () => {
  assert.ok(GATEWAY_MANAGED.STOP_MS >= GATEWAY_REQUEST_BACKSTOP_MS + 15_000);
});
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
  const workers: Worker[] = [];
  const gateway = new ManagedGateway(
    () => {
      const worker = new Worker();
      workers.push(worker);
      return worker;
    },
    () => {},
  );
  const opening = gateway.start('/tmp/synthetic-gateway-home');
  const rejected = assert.rejects(opening);
  workers[0]?.emit('message', {
    kind: GATEWAY_SIDECAR.READY,
    url: 'missing-port',
  });
  await rejected;
  assert.equal(workers[0]?.killed, 1);
  assert.equal(gateway.status().state, 'failed');
  workers[0]?.emit('exit', 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(workers.length, 1);
  assert.equal(gateway.status().state, 'failed');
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
  const rejected = assert.rejects(opening, /GATEWAY_UPSTREAM_ABSENT/);
  worker.emit('message', {
    kind: GATEWAY_SIDECAR.ERROR,
    code: 'GATEWAY_UPSTREAM_ABSENT',
  });
  await rejected;
  assert.equal(worker.killed, 1);
  worker.emit('exit', 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(disconnected, 1);
});
void test('out-of-catalog error text never reaches the caller error', async () => {
  const worker = new Worker();
  const gateway = new ManagedGateway(
    () => worker,
    () => {},
  );
  const opening = gateway.start('/tmp/synthetic-gateway-home');
  const captured = opening.then(
    () => null,
    (error: unknown) => error,
  );
  worker.emit('message', {
    kind: GATEWAY_SIDECAR.ERROR,
    code: 'synthetic-canary-secret\nsecond-line',
  });
  const failure = await captured;
  assert.ok(failure instanceof Error);
  assert.ok(!failure.message.includes('synthetic-canary-secret'));
  assert.equal(worker.killed, 1);
  worker.emit('exit', 1);
});
void test('a child message during running is a protocol violation and kills the utility', async () => {
  const worker = new Worker();
  const gateway = new ManagedGateway(
    () => worker,
    () => {},
  );
  const opening = gateway.start('/tmp/synthetic-gateway-home');
  worker.spawn();
  worker.emit('message', {
    kind: GATEWAY_SIDECAR.READY,
    url: 'http://127.0.0.1:4040',
    port: 4040,
  });
  await opening;
  worker.emit('message', {
    kind: GATEWAY_SIDECAR.READY,
    url: 'http://127.0.0.1:4040',
    port: 4040,
  });
  assert.equal(worker.killed, 1);
  worker.emit('exit', 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(gateway.status().state, 'failed');
});
void test('a pre-spawn start deadline still terminates a late-spawning child', async () => {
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
  worker.spawn();
  assert.equal(worker.killed, 2);
  worker.emit('message', {
    kind: GATEWAY_SIDECAR.READY,
    url: 'http://127.0.0.1:4040',
    port: 4040,
  });
  assert.equal(gateway.status().state, 'failed');
  worker.emit('exit', 1);
});
void test('a crash after ready reports failed, and a manual retry can succeed', async () => {
  const workers: Worker[] = [];
  const gateway = new ManagedGateway(
    () => {
      const worker = new Worker();
      workers.push(worker);
      return worker;
    },
    () => {},
  );
  const opening = gateway.start('/tmp/synthetic-gateway-home');
  workers[0]?.spawn();
  workers[0]?.emit('message', {
    kind: GATEWAY_SIDECAR.READY,
    url: 'http://127.0.0.1:4040',
    port: 4040,
  });
  await opening;
  workers[0]?.emit('exit', 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(gateway.status().state, 'failed');
  assert.equal(workers.length, 1);
  const retry = gateway.start('/tmp/synthetic-gateway-home');
  assert.equal(workers.length, 2);
  workers[1]?.spawn();
  workers[1]?.emit('message', {
    kind: GATEWAY_SIDECAR.READY,
    url: 'http://127.0.0.1:4040',
    port: 4040,
  });
  assert.equal((await retry).port, 4040);
  assert.equal(gateway.status().state, 'running');
  workers[1]?.emit('exit', 0);
});
void test('a non-loopback ready origin is rejected and killed', async () => {
  const worker = new Worker();
  const gateway = new ManagedGateway(
    () => worker,
    () => {},
  );
  const opening = gateway.start('/tmp/synthetic-gateway-home');
  const rejected = assert.rejects(opening);
  worker.emit('message', {
    kind: GATEWAY_SIDECAR.READY,
    url: 'http://evil.example.com:4040',
    port: 4040,
  });
  await rejected;
  assert.equal(worker.killed, 1);
  worker.emit('exit', 1);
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
void test('a requested stop during startup settles as stopped, not failed', async () => {
  const worker = new Worker();
  const gateway = new ManagedGateway(
    () => worker,
    () => {},
  );
  const opening = gateway.start('/tmp/synthetic-gateway-home');
  const rejected = assert.rejects(opening);
  const stopping = gateway.stop();
  worker.emit('spawn');
  worker.emit('exit', 0);
  await rejected;
  await stopping;
  assert.equal(gateway.status().state, 'stopped');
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

void test('a validated post-ready tunnel readiness message is accepted while malformed messages still fail', async () => {
  const worker = new Worker();
  const { parseTunnelReadyState } =
    await import('@gyblos/desktop/tunnel-managed');
  const { GATEWAY_TUNNEL_SIDECAR } = await import('@gyblos/protocol/buyer-api');
  const gateway = new ManagedGateway(
    () => worker,
    () => {},
    25,
    25,
    (message) => parseTunnelReadyState(message) !== undefined,
  );
  const opening = gateway.start('/tmp/synthetic-gateway-home');
  worker.emit('spawn');
  worker.emit('message', {
    kind: GATEWAY_SIDECAR.READY,
    url: 'http://127.0.0.1:4040',
    port: 4040,
  });
  await opening;
  worker.emit('message', {
    kind: GATEWAY_TUNNEL_SIDECAR.READY_STATE,
    ready: false,
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(worker.killed, 0);
  assert.equal(gateway.status().state, 'running');
  worker.emit('message', {
    kind: GATEWAY_TUNNEL_SIDECAR.READY_STATE,
    ready: false,
    extra: true,
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(worker.killed, 1);
  worker.emit('exit', 1);
});
