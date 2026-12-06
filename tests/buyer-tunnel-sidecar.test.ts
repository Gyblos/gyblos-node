import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { tunnelCredential } from '@gyblos/buyer/portal-tunnel';
import {
  TUNNEL_CODES,
  type TunnelCode,
} from '@gyblos/buyer/portal-tunnel-constants';
import { runTunnelPortalSidecar } from '@gyblos/buyer/portal-tunnel-sidecar';
import { buyerTunnelLayout } from '@gyblos/config/home-portal';
import {
  PORTAL_SIDECAR,
  PORTAL_TUNNEL_SIDECAR,
} from '@gyblos/protocol/buyer-api';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';
import { ensurePrivateDirectory } from '@gyblos/runtime/private-file';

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
void test('the tunnel sidecar reports ready only after connector readiness and drains the portal before stopping the connector', async (t) => {
  const directory = await home(t);
  const port = new Port();
  const order: string[] = [];
  let capturedToken = '';
  let exitCode = -1;
  const running = runTunnelPortalSidecar(
    port,
    {
      GYBLOS_HOME: directory,
      GYBLOS_CLOUDFLARE_TUNNEL_TOKEN: 'synthetic-token-canary',
    },
    'https://portal.example.com',
    (code) => {
      exitCode = code;
    },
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
        },
        async close() {
          order.push('close');
        },
      }),
      launch: (token, _environment, readiness) => {
        capturedToken = token;
        order.push('launch');
        setTimeout(() => readiness(true), 0);
        return {
          exited: new Promise(() => {}),
          async stop() {
            order.push('connector-stop');
          },
        };
      },
    },
  );
  const deadline = performance.now() + 5000;
  while (!port.posted.length && performance.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(port.posted, [
    {
      kind: PORTAL_SIDECAR.READY,
      url: 'http://127.0.0.1:4040',
      port: 4040,
    },
  ]);
  assert.equal(capturedToken, 'synthetic-token-canary');
  port.emit('message', { data: PORTAL_SIDECAR.STOP });
  await running;
  assert.equal(exitCode, 0);
  assert.deepEqual(order, ['launch', 'drain', 'connector-stop', 'close']);
  assert.equal(
    JSON.stringify(port.posted).includes('synthetic-token-canary'),
    false,
  );
});

async function runSidecarOnce(directory: string, token: string) {
  const port = new Port();
  const running = runTunnelPortalSidecar(
    port,
    {
      GYBLOS_HOME: directory,
      GYBLOS_CLOUDFLARE_TUNNEL_TOKEN: token,
    },
    'https://portal.example.com',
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
        setTimeout(() => readiness(true), 0);
        return {
          exited: new Promise(() => {}),
          async stop() {},
        };
      },
    },
  );
  const deadline = performance.now() + 5000;
  while (!port.posted.length && performance.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(port.posted[0], {
    kind: PORTAL_SIDECAR.READY,
    url: 'http://127.0.0.1:4040',
    port: 4040,
  });
  port.emit('message', { data: PORTAL_SIDECAR.STOP });
  await running;
}

void test('a shared home keeps the CLI token untouched and a desktop-only home creates no copy', async (t) => {
  const shared = await home(t);
  const sharedLayout = buyerTunnelLayout({ GYBLOS_HOME: shared });
  await ensurePrivateDirectory(sharedLayout.root);
  const cliToken = 'cli-token-canary';
  assert.equal(
    await tunnelCredential(
      sharedLayout,
      { GYBLOS_CLOUDFLARE_TUNNEL_TOKEN: cliToken },
      { persist: true },
    ),
    cliToken,
  );
  assert.equal(await readFile(sharedLayout.token, 'utf8'), cliToken);
  await runSidecarOnce(shared, 'desktop-token-canary');
  assert.equal(await readFile(sharedLayout.token, 'utf8'), cliToken);
  const clean = await home(t);
  const cleanLayout = buyerTunnelLayout({ GYBLOS_HOME: clean });
  await runSidecarOnce(clean, 'desktop-token-canary');
  assert.equal(
    await readFile(cleanLayout.token, 'utf8').then(
      () => 'present',
      () => undefined,
    ),
    undefined,
  );
});

void test('startup failure surfaces only a catalog code and diagnostics omit token, URL and raw error text', async (t) => {
  const directory = await home(t);
  const port = new Port();
  const records: DiagnosticRecord[] = [];
  const token = 'synthetic-token-canary';
  const publicUrl = 'https://canary.example.com';
  let exitCode = -1;
  await runTunnelPortalSidecar(
    port,
    { GYBLOS_HOME: directory, GYBLOS_CLOUDFLARE_TUNNEL_TOKEN: token },
    publicUrl,
    (code) => {
      exitCode = code;
    },
    {
      start: async () => {
        throw new Error(`raw failure ${token} ${publicUrl}`);
      },
      diagnosticSink: (record) => {
        records.push(record);
      },
    },
  );
  assert.equal(exitCode, 1);
  const error = port.posted.find(
    (message) =>
      message &&
      typeof message === 'object' &&
      (message as Record<string, unknown>).kind === PORTAL_SIDECAR.ERROR,
  );
  assert.ok(error);
  assert.match(JSON.stringify(error), /TUNNEL_|PORTAL_/);
  const serialized = JSON.stringify({ records, posted: port.posted });
  assert.equal(serialized.includes(token), false);
  assert.equal(serialized.includes(publicUrl), false);
  assert.equal(serialized.includes('raw failure'), false);
});
void test('a connector exit before readiness fails startup with the owned tunnel code', async (t) => {
  const directory = await home(t);
  const port = new Port();
  let exitCode = -1;
  await runTunnelPortalSidecar(
    port,
    {
      GYBLOS_HOME: directory,
      GYBLOS_CLOUDFLARE_TUNNEL_TOKEN: 'synthetic-token-canary',
    },
    'https://portal.example.com',
    (code) => {
      exitCode = code;
    },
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
      launch: () => ({
        exited: Promise.resolve(TUNNEL_CODES.EXIT),
        async stop() {},
      }),
    },
  );
  assert.equal(exitCode, 1);
  assert.deepEqual(port.posted, [
    { kind: PORTAL_SIDECAR.ERROR, code: TUNNEL_CODES.EXIT },
  ]);
});

void test('startup cleanup failures are diagnosed and error publication follows cleanup', async (t) => {
  const directory = await home(t);
  const port = new Port();
  const records: DiagnosticRecord[] = [];
  const order: string[] = [];
  const post = port.postMessage.bind(port);
  port.postMessage = (message: unknown) => {
    order.push('error');
    post(message);
  };
  await runTunnelPortalSidecar(
    port,
    {
      GYBLOS_HOME: directory,
      GYBLOS_CLOUDFLARE_TUNNEL_TOKEN: 'synthetic-token-canary',
    },
    'https://portal.example.com',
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
        async close() {
          order.push('close');
        },
      }),
      launch: () => ({
        exited: Promise.resolve(TUNNEL_CODES.READY),
        async stop() {
          throw new Error('synthetic cleanup failure');
        },
      }),
      diagnosticSink: (record) => {
        records.push(record);
      },
    },
  );
  assert.ok(records.some((record) => record.code === TUNNEL_CODES.STOP));
  assert.equal(order.includes('close'), true);
  assert.equal(port.posted.length, 1);
  assert.equal(order[0], 'close');
});

void test('STOP during connector startup interrupts the wait and the desktop portal upstream remains explicit', async (t) => {
  const directory = await home(t);
  const port = new Port();
  const order: string[] = [];
  const running = runTunnelPortalSidecar(
    port,
    {
      GYBLOS_HOME: directory,
      GYBLOS_CLOUDFLARE_TUNNEL_TOKEN: 'synthetic-token-canary',
    },
    'https://portal.example.com',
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
        },
        async close() {
          order.push('close');
        },
      }),
      launch: () => {
        setTimeout(
          () => port.emit('message', { data: PORTAL_SIDECAR.STOP }),
          0,
        );
        return {
          exited: new Promise(() => {}),
          async stop() {
            order.push('connector-stop');
          },
        };
      },
    },
  );
  await running;
  assert.deepEqual(port.posted, []);
  assert.deepEqual(order, ['drain', 'connector-stop', 'close']);
  const { desktopTunnelPortalOptions } =
    await import('@gyblos/buyer/portal-tunnel-sidecar');
  const options = desktopTunnelPortalOptions(
    { GYBLOS_HOME: directory },
    undefined,
  );
  assert.equal(options.upstreamPort, 4033);
  assert.equal(options.addressMode, 'cloudflare');
});
