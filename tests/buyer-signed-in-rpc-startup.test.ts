import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { buyerProfile } from '@gyblos/buyer/profile-session';
import { endpointToken } from '@gyblos/buyer/session-requirements';
import { DEVNET_USDC, FILE_MODES, MAINNET_RPC_URL } from '@gyblos/config';
import { BUYER_AUTH_KEYS, BUYER_AUTH_ORIGIN } from '@gyblos/config/buyer-auth';
import { RPC_PROXY_URL } from '@gyblos/config/rpc-proxy';
import type { RpcFetch } from '@gyblos/node/request-timing';
import { setupRole } from '@gyblos/node/roles';
import { createBuyerObservationRpc } from '@gyblos/payments-upto';
import { BUYER_API, parseBuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import {
  BUYER_AUTH_LIMITS,
  BUYER_AUTH_ROUTES,
  BUYER_AUTH_STATUS,
  issueBuyerAccess,
} from '@gyblos/protocol/buyer-auth';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { endpoint } from './support/native-fixture';
import { NATIVE_CAPABILITY } from './support/native-runtime';
import { paidBuyerConfiguration } from './support/paid-acceptance-config';
import { issue, key, refreshToken, signer, until } from './support/rpc-route';

const captured: [string, RpcFetch | undefined][] = [];
Reflect.set(globalThis, 'capturedStartupChecks', captured);
const checks = import.meta.resolve('@gyblos/buyer/channel-checks');
const manager = import.meta.resolve('@gyblos/buyer/session-manager');
const capturing = `import * as real from ${JSON.stringify(checks)};
export * from ${JSON.stringify(checks)};
export function channelChecksAt(rpcUrl, fetcher) {
  globalThis.capturedStartupChecks.push([rpcUrl, fetcher]);
  return real.channelChecksAt(rpcUrl, fetcher);
}`;
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === './channel-checks' && context.parentURL === manager
      ? {
          url: 'data:text/javascript,' + encodeURIComponent(capturing),
          shortCircuit: true,
        }
      : next(name, context),
});
after(() => {
  hooks.deregister();
  Reflect.deleteProperty(globalThis, 'capturedStartupChecks');
});

void test(
  'startBuyer gives the paid runtime of a signed-in mainnet buyer the fetch that reads through the RPC proxy',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async (t) => {
    const directory = await realpath(
      await mkdtemp(join(tmpdir(), 'gyblos-signed-in-rpc-')),
    );
    t.after(() => rm(directory, { recursive: true, force: true }));
    t.mock.property(process, 'env', {
      ...process.env,
      GYBLOS_HOME: join(directory, 'home'),
      GYBLOS_LAB_HOME: join(directory, 'lab'),
      GYBLOS_CONFIG: join(directory, 'config.toml'),
      GYBLOS_RPC_URL: MAINNET_RPC_URL,
    });
    await writeFile(
      join(directory, 'config.toml'),
      'version = 1\n[node]\nnetwork = "devnet"\n',
      { mode: FILE_MODES.privateFile },
    );
    const role = await setupRole({ role: P2P_ROLES.BUYER, mint: DEVNET_USDC });
    assert.ok(role.role === P2P_ROLES.BUYER && role.buyer);
    await paidBuyerConfiguration(
      role.buyer,
      'ab'.repeat(32),
      [],
      MAINNET_RPC_URL,
    );
    const pinned = BUYER_AUTH_KEYS[0];
    const pin = (value: unknown) =>
      Object.defineProperty(BUYER_AUTH_KEYS, 0, { value, configurable: true });
    pin(key);
    t.after(() => pin(pinned));
    const now = Date.now();
    await buyerProfile(process.env, role.nodeId, [key]).login(
      {
        ...(await issueBuyerAccess(key.kid, role.nodeId, now, signer)),
        status: BUYER_AUTH_STATUS.AUTHORIZED,
        accountId: '42',
        refreshToken,
        refreshExpiresAt: now + BUYER_AUTH_LIMITS.refreshMs,
      },
      true,
    );
    const sent: string[] = [];
    const request = globalThis.fetch;
    t.mock.method(
      globalThis,
      'fetch',
      async (input: URL | string, init?: RequestInit) => {
        const url = String(input);
        sent.push(url);
        if (url === new URL(BUYER_AUTH_ROUTES.RPC, BUYER_AUTH_ORIGIN).href)
          return Response.json(await issue(Date.now(), role.nodeId));
        if (url !== RPC_PROXY_URL && url !== MAINNET_RPC_URL)
          return new Response(null, { status: 503 });
        const { id }: { id: unknown } = JSON.parse(String(init?.body));
        return Response.json({ jsonrpc: '2.0', id, result: 7 });
      },
    );
    const { startBuyer } = await import('@gyblos/buyer/buyer-startup');
    const host = await startBuyer({ port: 0, bind: (key) => endpoint(key) });
    try {
      assert.equal(captured.length, 1);
      const [rpcUrl, fetcher] = captured[0]!;
      assert.equal(rpcUrl, MAINNET_RPC_URL);
      assert.ok(fetcher, 'the paid runtime received no routed fetch');
      const rpc = createBuyerObservationRpc(rpcUrl, fetcher);
      await until(async () => {
        assert.equal(await rpc.getSlot().send(), 7n);
        return sent.includes(RPC_PROXY_URL);
      });
      const owner = { authorization: 'Bearer ' + (await endpointToken()) };
      const ask = (path: string, headers = {}) =>
        request(new URL(path, host.url), {
          headers: { ...owner, ...headers },
        });
      const policy = parseBuyerApiPolicy(
        await (await ask(BUYER_API.STATUS_PATH)).json(),
      );
      sent.length = 0;
      const balance = await ask(BUYER_API.BALANCE_PATH, {
        'if-match': '"' + policy.policyId + '"',
      });
      assert.deepEqual(await balance.json(), {
        balanceAtomic: null,
        solLamports: null,
      });
      assert.deepEqual(sent, [RPC_PROXY_URL, RPC_PROXY_URL]);
    } finally {
      await host.close();
    }
  },
);
