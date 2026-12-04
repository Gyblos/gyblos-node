import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { runGatewaySidecar } from '@gyblos/buyer/gateway-sidecar';
import { BuyerGatewayStartupError } from '@gyblos/buyer/gateway-startup';
import { GATEWAY_SIDECAR } from '@gyblos/protocol/buyer-api';

class Port extends EventEmitter {
  posted: unknown[] = [];
  postMessage(message: unknown) {
    this.posted.push(message);
  }
}
const KINDS = (port: Port) =>
  port.posted.map((message) =>
    message && typeof message === 'object'
      ? (message as Record<string, unknown>).kind
      : undefined,
  );
function fixture(started: {
  fail?: Error & { code?: string };
  port?: number;
  closeFails?: boolean;
}) {
  const calls: { environment: unknown; upstreamPort?: number }[] = [];
  let closes = 0;
  const start = async (options: {
    environment: unknown;
    upstreamPort?: number;
  }) => {
    calls.push(options);
    if (started.fail) throw started.fail;
    return {
      url: `http://127.0.0.1:${started.port ?? 4040}`,
      port: started.port ?? 4040,
      upstreamPort: 4033,
      force() {},
      async close() {
        closes++;
        if (started.closeFails) throw new Error('cleanup failed');
      },
    };
  };
  return { calls, start: start as never, closes: () => closes };
}
void test('startup failure surfaces the owned code and exit 1 without binding', async () => {
  const controlled = fixture({
    fail: new BuyerGatewayStartupError('GATEWAY_UPSTREAM_ABSENT'),
  });
  const port = new Port();
  let code = -1;
  await runGatewaySidecar(
    port,
    { GYBLOS_HOME: '/synthetic' },
    (value) => {
      code = value;
    },
    controlled.start,
  );
  assert.equal(code, 1);
  const error = port.posted.find(
    (message) =>
      message &&
      typeof message === 'object' &&
      (message as Record<string, unknown>).kind === GATEWAY_SIDECAR.ERROR,
  ) as Record<string, unknown> | undefined;
  assert.ok(error);
  assert.equal(error.code, 'GATEWAY_UPSTREAM_ABSENT');
  assert.equal(controlled.calls.length, 1);
  assert.equal(controlled.calls[0]?.upstreamPort, 4033);
});
void test('the sidecar stays up after an unrelated message and stops on STOP', async () => {
  const controlled = fixture({});
  const port = new Port();
  let code = -1;
  const running = runGatewaySidecar(
    port,
    { GYBLOS_HOME: '/synthetic' },
    (value) => {
      code = value;
    },
    controlled.start,
  );
  await new Promise((resolve) => setImmediate(resolve));
  port.emit('message', { data: { kind: 'unrelated' } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(KINDS(port), [GATEWAY_SIDECAR.READY]);
  port.emit('message', { data: GATEWAY_SIDECAR.STOP });
  await running;
  assert.equal(code, 0);
  assert.equal(controlled.closes(), 1);
  const ready = port.posted[0] as Record<string, unknown>;
  assert.equal(ready.url, 'http://127.0.0.1:4040');
  assert.equal(ready.port, 4040);
});
void test('an early STOP suppresses READY and a failed close exits 1', async () => {
  const controlled = fixture({ closeFails: true });
  const port = new Port();
  let code = -1;
  const running = runGatewaySidecar(
    port,
    { GYBLOS_HOME: '/synthetic' },
    (value) => {
      code = value;
    },
    controlled.start,
  );
  port.emit('message', { data: GATEWAY_SIDECAR.STOP });
  await running;
  assert.equal(code, 1);
  assert.deepEqual(KINDS(port), []);
});
