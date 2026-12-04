import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  TUNNEL_CODES,
  type TunnelCode,
} from '@gyblos/buyer/gateway-tunnel-constants';
import { runTunnelGatewaySidecar } from '@gyblos/buyer/gateway-tunnel-sidecar';
import {
  GATEWAY_SIDECAR,
  GATEWAY_TUNNEL_SIDECAR,
} from '@gyblos/protocol/buyer-api';

import { syntheticBuyer } from './support/buyer-gateway-upstream';

class Port extends EventEmitter {
  posted: unknown[] = [];
  postMessage(message: unknown) {
    this.posted.push(message);
  }
}
async function home(t: test.TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-tunnel-sidecar-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

void test('post-ready connector readiness transitions are reported without ending the sidecar', async (t) => {
  const directory = await home(t);
  const port = new Port();
  let observe: ((ready: boolean) => void) | undefined;
  const running = runTunnelGatewaySidecar(
    port,
    {
      GYBLOS_HOME: directory,
      GYBLOS_CLOUDFLARE_TUNNEL_TOKEN: 'synthetic-token-canary',
    },
    'https://gateway.example.com',
    () => {},
    {
      start: async () => ({
        url: 'http://127.0.0.1:4040',
        port: 4040,
        upstreamPort: 4033,
        force() {},
        listenerDescriptor() {
          return 4;
        },
        async drain() {},
        async close() {},
      }),
      launch: (_token, _environment, readiness) => {
        observe = readiness;
        setTimeout(() => readiness(true), 0);
        return {
          exited: new Promise(() => {}),
          async stop() {},
        };
      },
    },
  );
  while (!port.posted.length)
    await new Promise((resolve) => setTimeout(resolve, 5));
  observe?.(false);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(port.posted.at(-1), {
    kind: GATEWAY_TUNNEL_SIDECAR.READY_STATE,
    ready: false,
  });
  observe?.(true);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(port.posted.at(-1), {
    kind: GATEWAY_TUNNEL_SIDECAR.READY_STATE,
    ready: true,
  });
  port.emit('message', { data: GATEWAY_SIDECAR.STOP });
  await running;
});
void test('the production gateway factory uses a distinct gateway listener forwarding to the desktop buyer', async (t) => {
  const directory = await home(t);
  const upstream = await syntheticBuyer({ port: 4033 });
  t.after(() => upstream.close());
  const port = new Port();
  let listenerDescriptor: number | undefined;
  const running = runTunnelGatewaySidecar(
    port,
    {
      GYBLOS_HOME: directory,
      GYBLOS_CLOUDFLARE_TUNNEL_TOKEN: 'synthetic-token-canary',
    },
    'https://gateway.example.com',
    () => {},
    {
      launch: (_token, _environment, readiness, descriptor) => {
        listenerDescriptor = descriptor;
        setTimeout(() => readiness(true), 0);
        return {
          exited: new Promise(() => {}),
          async stop() {},
        };
      },
    },
  );
  try {
    const deadline = performance.now() + 5000;
    while (!port.posted.length && performance.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 5));
    const ready = port.posted[0] as Record<string, unknown>;
    assert.equal(ready.kind, GATEWAY_SIDECAR.READY);
    assert.notEqual(ready.port, upstream.port);
    if (process.platform === 'win32')
      assert.equal(listenerDescriptor, undefined);
    else assert.equal(typeof listenerDescriptor, 'number');
    const key = 'gyb_' + 'K'.repeat(43);
    const response = await fetch(String(ready.url) + '/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': key,
        'content-type': 'application/json',
        connection: 'close',
      },
      body: JSON.stringify({ synthetic: true }),
    });
    assert.equal(response.status, 200);
    await response.arrayBuffer();
    assert.equal(upstream.forwarded().length, 1);
  } finally {
    port.emit('message', { data: GATEWAY_SIDECAR.STOP });
    await running;
  }
});

void test('a post-ready connector crash finishes the gateway drain before publishing failure', async (t) => {
  const directory = await home(t);
  const port = new Port();
  const order: string[] = [];
  let releaseDrain = () => {};
  let exitConnector: (code: TunnelCode) => void = () => {};
  const running = runTunnelGatewaySidecar(
    port,
    {
      GYBLOS_HOME: directory,
      GYBLOS_CLOUDFLARE_TUNNEL_TOKEN: 'synthetic-token-canary',
    },
    'https://gateway.example.com',
    () => {},
    {
      start: async () => ({
        url: 'http://127.0.0.1:4040',
        port: 4040,
        upstreamPort: 4033,
        force() {},
        listenerDescriptor() {
          return 4;
        },
        async drain() {
          order.push('drain');
          await new Promise<void>((resolve) => {
            releaseDrain = resolve;
          });
        },
        async close() {
          order.push('close');
        },
      }),
      launch: (_token, _environment, readiness) => {
        setTimeout(() => readiness(true), 0);
        return {
          exited: new Promise<TunnelCode>((resolve) => {
            exitConnector = resolve;
          }),
          async stop() {
            order.push('connector-stop');
          },
        };
      },
      diagnosticSink: () => {},
    },
  );
  const deadline = performance.now() + 5000;
  while (!port.posted.length && performance.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(port.posted.length, 1);
  exitConnector(TUNNEL_CODES.EXIT);
  const draining = new Promise<void>((resolve) => {
    const check = () => {
      if (order.includes('drain')) resolve();
      else setImmediate(check);
    };
    check();
  });
  await draining;
  assert.deepEqual(port.posted.at(-1), {
    kind: GATEWAY_TUNNEL_SIDECAR.READY_STATE,
    ready: false,
  });
  releaseDrain();
  await running;
  assert.deepEqual(order, ['drain', 'connector-stop', 'close']);
  assert.deepEqual(port.posted.at(-1), {
    kind: GATEWAY_SIDECAR.ERROR,
    code: TUNNEL_CODES.EXIT,
  });
});
