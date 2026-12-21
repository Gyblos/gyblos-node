import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const captured: unknown[] = [];
Reflect.set(globalThis, 'capturedChannelChecks', captured);
const originalHome = process.env.GYBLOS_HOME;
const homeDirectory = mkdtempSync(join(tmpdir(), 'gyblos-rpc-fetch-wiring-'));
process.env.GYBLOS_HOME = join(homeDirectory, 'home');
let hooks: { deregister(): void } | undefined;
after(() => {
  hooks?.deregister();
  Reflect.deleteProperty(globalThis, 'capturedChannelChecks');
  if (originalHome === undefined) delete process.env.GYBLOS_HOME;
  else process.env.GYBLOS_HOME = originalHome;
  rmSync(homeDirectory, { recursive: true, force: true });
});

const realChecks = import.meta.resolve('@gyblos/buyer/channel-checks');
const manager = import.meta.resolve('@gyblos/buyer/session-manager');
const capturing = `import * as real from ${JSON.stringify(realChecks)};
export * from ${JSON.stringify(realChecks)};
export function channelChecksAt(rpcUrl, fetcher) {
  globalThis.capturedChannelChecks.push([rpcUrl, fetcher]);
  return real.channelChecksAt(rpcUrl, fetcher);
}`;
hooks = registerHooks({
  resolve(name, context, next) {
    return name === './channel-checks' && context.parentURL === manager
      ? {
          url: 'data:text/javascript,' + encodeURIComponent(capturing),
          shortCircuit: true,
        }
      : next(name, context);
  },
});

void test('the buyer manager passes the startup RPC fetch to its channel checks', async () => {
  const { makeManager } = await import('@gyblos/buyer/session-manager');
  const rpcUrl = 'http://127.0.0.1:1';
  const context = {
    prepared: {
      config: {
        discovery: undefined,
        sellers: [],
        request: { maxAtomic: '1000' },
      },
    },
    role: { rpcUrl },
    endpoint: {},
    relayOnly: false,
    dependencies: {},
  } as unknown as Parameters<typeof makeManager>[0];
  const policy = {
    depositAtomic: '10000',
    lifetimeMs: 3600000,
    withdrawDelaySeconds: 900,
  } as unknown as Parameters<typeof makeManager>[2];
  const rpcFetch = async () => new Response(null, { status: 503 });
  makeManager(context, { rpcFetch }, policy, {
    selections: new Map(),
    sending: new Map(),
  });
  assert.deepEqual(captured, [[rpcUrl, rpcFetch]]);
});
