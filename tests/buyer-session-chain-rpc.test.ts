import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { sessionChains } from '@gyblos/buyer/session-requirements';
import { DEVNET_USDC } from '@gyblos/config';
import {
  buyerBackendRpcs,
  buyerSessionPoolChain,
} from '@gyblos/node/buyer-session-chain';
import { setupRole } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { sessionRig } from './support/batch-session';

type OpenPool = (
  ...args: Parameters<typeof buyerSessionPoolChain>
) => ReturnType<typeof buyerSessionPoolChain>;

async function readsThroughComposedFetch(t: TestContext, open: OpenPool) {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), 'gyblos-session-chain-rpc-')),
  );
  t.mock.property(process, 'env', {
    ...process.env,
    GYBLOS_HOME: join(directory, 'home'),
  });
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('the default fetch is not used'),
  );
  const role = await setupRole({ role: P2P_ROLES.BUYER, mint: DEVNET_USDC });
  const rig = await sessionRig();
  const urls: string[] = [];
  const pool = await open(
    role,
    undefined,
    async () => rig.buyerOptions.payer,
    async (url) => {
      urls.push(url);
      return new Response(null, { status: 503 });
    },
  );
  t.after(async () => {
    await pool.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  await assert.rejects(pool.allocate(rig.terms));
  assert.ok(urls.length > 0);
  assert.ok(urls.every((url) => url === role.rpcUrl));
}

void test('the buyer channel backend reads the chain through the RPC fetch the buyer composes', (t) =>
  readsThroughComposedFetch(t, buyerSessionPoolChain));

void test('the buyer startup option for the RPC fetch reaches the channel backend', (t) =>
  readsThroughComposedFetch(t, (role, limit, payer, rpcFetch) =>
    sessionChains({ payer, rpcFetch }).pool(role, limit),
  ));

void test('the channel backend keeps the opening absence proof and its hints on the configured RPC, never on the composed fetch', async (t) => {
  const url = 'http://127.0.0.1:9';
  const direct: string[] = [];
  t.mock.method(globalThis, 'fetch', async (target: string) => {
    direct.push(String(target));
    return new Response(null, { status: 503 });
  });
  const composed: string[] = [];
  const rpcs = buyerBackendRpcs(url, async (target) => {
    composed.push(target);
    return new Response(null, { status: 503 });
  });
  await rpcs.absenceRpc
    .getSlot()
    .send()
    .catch(() => undefined);
  assert.deepEqual([direct, composed], [[url], []]);
  await rpcs.rpc
    .getSlot()
    .send()
    .catch(() => undefined);
  assert.deepEqual([direct, composed], [[url], [url]]);
});
