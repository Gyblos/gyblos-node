import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { BUYER_OPENING_RECONCILE_DIAGNOSTICS } from '@gyblos/buyer/constants';
import { makeManager } from '@gyblos/buyer/session-manager';
import { BUYER_KEY_CODES } from '@gyblos/protocol/buyer-api-keys';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import { DIAGNOSTIC_OUTCOMES } from '@gyblos/runtime/constants';

import { unsentRig, type Records } from './support/unsent-opening';

type Manager = ReturnType<typeof makeManager>;
type Parameter<Index extends number> = Parameters<typeof makeManager>[Index];

const SELLER = '34'.repeat(32);
const BUYER = '78'.repeat(32);
const MINT = '9a'.repeat(32);
const REQUEST_ID = '11'.repeat(16);

function cast<T>(value: unknown): T {
  return value as T;
}

async function pendingHome(t: TestContext) {
  const { rig, records } = await unsentRig(t);
  const original = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = rig.root;
  t.after(() => {
    if (original === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = original;
  });
  return { owner: rig.terms.owner, records };
}

function manager(
  home: { owner: string; records: Records },
  keysBlocked?: () => Promise<boolean>,
): Manager {
  const state = cast<Parameter<3>>({
    selections: new Map(),
    sending: new Map(),
    ...(keysBlocked ? { keysBlocked } : {}),
  });
  const context = cast<Parameter<0>>({
    prepared: {
      config: {
        sellers: [{ nodeId: SELLER, owner: home.owner }],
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
    diagnostics: (record: Records[number]) => home.records.push(record),
  });
  const policy = cast<Parameter<2>>({
    depositAtomic: '10000',
    lifetimeMs: 3_600_000,
    withdrawDelaySeconds: 900,
  });
  const options = cast<Parameter<1>>({
    channelClock: () => 1_800_000_000_000,
    observeChannel: async () => {
      throw new Error('no channel is expected');
    },
  });
  return makeManager(context, options, policy, state);
}

function choice(owner: string) {
  return cast<Parameters<Manager['inspectChannel']>[0]>({
    nodeId: SELLER,
    owner,
  });
}

function quote(owner: string) {
  return cast<SignedOfferV2>({
    offer: {
      nodeId: SELLER,
      owner,
      buyer: BUYER,
      network: 'devnet',
      mint: MINT,
      maxAtomic: '1000',
      requestId: REQUEST_ID,
    },
  });
}

void test('a blocked buyer key refuses the picked seller before a pending opening is probed', async (t) => {
  const home = await pendingHome(t);
  const result = await manager(home, async () => true).inspectChannel(
    choice(home.owner),
    new AbortController().signal,
  );
  assert.equal(result.blocker, BUYER_KEY_CODES.REVIEW);
  assert.equal(home.records.length, 0);
});

void test('a blocked buyer key refuses the pinned seller before a pending opening is probed', async (t) => {
  const home = await pendingHome(t);
  const result = await manager(home, async () => true).pinned(
    new AbortController().signal,
  );
  assert.equal(result.blocker, BUYER_KEY_CODES.REVIEW);
  assert.equal(home.records.length, 0);
});

void test('a blocked buyer key refuses the selected quote before a pending opening is probed', async (t) => {
  const home = await pendingHome(t);
  await assert.rejects(
    manager(home, async () => true).checkChannel(
      quote(home.owner),
      new AbortController().signal,
    ),
    { code: BUYER_KEY_CODES.REVIEW },
  );
  assert.equal(home.records.length, 0);
});

void test('a session whose key store is not bound refuses the picked seller before a pending opening is probed', async (t) => {
  const home = await pendingHome(t);
  const result = await manager(home).inspectChannel(
    choice(home.owner),
    new AbortController().signal,
  );
  assert.equal(result.blocker, BUYER_KEY_CODES.REVIEW);
  assert.equal(home.records.length, 0);
});

void test('an unblocked buyer key probes the pending opening before the channel rules', async (t) => {
  const home = await pendingHome(t);
  const result = await manager(home, async () => false).inspectChannel(
    choice(home.owner),
    new AbortController().signal,
  );
  assert.notEqual(result.blocker, BUYER_KEY_CODES.REVIEW);
  assert.deepEqual(
    home.records.map((record) => [
      record.operation,
      record.phase,
      record.outcome,
    ]),
    [
      [
        BUYER_OPENING_RECONCILE_DIAGNOSTICS.operation,
        BUYER_OPENING_RECONCILE_DIAGNOSTICS.phases.RECONCILE,
        DIAGNOSTIC_OUTCOMES.FAILURE,
      ],
    ],
  );
});
