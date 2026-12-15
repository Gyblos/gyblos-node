import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { makeManager } from '@gyblos/buyer/session-manager';
import { BUYER_KEY_CODES } from '@gyblos/protocol/buyer-api-keys';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';

type Manager = ReturnType<typeof makeManager>;
type Parameter<Index extends number> = Parameters<typeof makeManager>[Index];

const NOW = 1_800_000_000_000;
const SELLER = '34'.repeat(32);
const OWNER = '56'.repeat(32);
const BUYER = '78'.repeat(32);
const MINT = '9a'.repeat(32);
const REQUEST_ID = '11'.repeat(16);

function cast<T>(value: unknown): T {
  return value as T;
}

async function isolatedHome(context: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'buyer-credential-'));
  const originalHome = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = join(directory, 'product');
  context.after(async () => {
    if (originalHome === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = originalHome;
    await rm(directory, { recursive: true, force: true });
  });
}

function manager(keysBlocked: () => Promise<boolean>): Manager {
  const state = cast<Parameter<3>>({
    selections: new Map(),
    sending: new Map(),
    keysBlocked,
  });
  const context = cast<Parameter<0>>({
    prepared: {
      config: {
        sellers: [{ nodeId: SELLER, owner: OWNER }],
        pinnedNodeId: SELLER,
        discovery: { open: true },
        request: { network: 'devnet', asset: MINT, maxAtomic: '1000' },
      },
    },
    role: {
      role: P2P_ROLES.BUYER,
      buyer: BUYER,
      mint: MINT,
      rpcUrl: 'http://127.0.0.1:1',
    },
    endpoint: {},
    relayOnly: false,
    dependencies: {},
  });
  const policy = cast<Parameter<2>>({
    depositAtomic: '10000',
    lifetimeMs: 3_600_000,
    withdrawDelaySeconds: 900,
  });
  const options = cast<Parameter<1>>({
    channelClock: () => NOW,
    observeChannel: async () => {
      throw new Error('no channel is expected');
    },
  });
  return makeManager(context, options, policy, state);
}

function choice() {
  return cast<Parameters<Manager['inspectChannel']>[0]>({
    nodeId: SELLER,
    owner: OWNER,
  });
}

function quote() {
  return cast<SignedOfferV2>({
    offer: {
      nodeId: SELLER,
      owner: OWNER,
      buyer: BUYER,
      network: 'devnet',
      mint: MINT,
      maxAtomic: '1000',
      requestId: REQUEST_ID,
    },
  });
}

void test('a blocked buyer key refuses the picked seller before any pending opening is probed', async (t) => {
  await isolatedHome(t);
  const result = await manager(async () => true).inspectChannel(
    choice(),
    new AbortController().signal,
  );
  assert.equal(result.blocker, BUYER_KEY_CODES.REVIEW);
});

void test('a blocked buyer key refuses the pinned seller before any pending opening is probed', async (t) => {
  await isolatedHome(t);
  const result = await manager(async () => true).pinned(
    new AbortController().signal,
  );
  assert.equal(result.blocker, BUYER_KEY_CODES.REVIEW);
});

void test('a blocked buyer key refuses the selected quote before any pending opening is probed', async (t) => {
  await isolatedHome(t);
  await assert.rejects(
    manager(async () => true).checkChannel(
      quote(),
      new AbortController().signal,
    ),
    { code: BUYER_KEY_CODES.REVIEW },
  );
});

void test('an unblocked buyer key leaves the picked seller to the channel rules', async (t) => {
  await isolatedHome(t);
  const result = await manager(async () => false).inspectChannel(
    choice(),
    new AbortController().signal,
  );
  assert.notEqual(result.blocker, BUYER_KEY_CODES.REVIEW);
});
