import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { makeManager } from '@gyblos/buyer/session-manager';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

type Manager = ReturnType<typeof makeManager>;
type Parameter<Index extends number> = Parameters<typeof makeManager>[Index];

const SELLER = '34'.repeat(32);
const BUYER = '78'.repeat(32);
const MINT = '9a'.repeat(32);
const REQUEST_ID = '11'.repeat(16);

function cast<T>(value: unknown): T {
  return value as T;
}

async function emptyHome(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-requoted-wiring-'));
  const original = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = root;
  t.after(async () => {
    if (original === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = original;
    await rm(root, { recursive: true, force: true });
  });
}

function manager(): Manager {
  const state = cast<Parameter<3>>({
    selections: new Map(),
    sending: new Map(),
    keysBlocked: async () => false,
  });
  const session = {
    depositAtomic: '10000',
    renewalBudgetAtomic: '20000',
    whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    automaticChannels: true,
    lifetimeMs: 3_600_000,
    withdrawDelaySeconds: 900,
  };
  const context = cast<Parameter<0>>({
    prepared: {
      config: {
        sellers: [{ nodeId: SELLER }],
        pinnedNodeId: SELLER,
        discovery: { open: true },
        request: { network: 'devnet', asset: MINT, maxAtomic: '1000' },
        session,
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
    diagnostics: () => {},
  });
  const options = cast<Parameter<1>>({
    payer: BUYER,
    channelClock: () => 1_800_000_000_000,
    observeChannel: async () => {
      throw new Error('no channel is expected');
    },
  });
  return makeManager(context, options, session as Parameter<2>, state);
}

function quote(): SignedOfferV2 {
  return cast<SignedOfferV2>({
    offer: {
      requestId: REQUEST_ID,
      nodeId: SELLER,
      buyer: BUYER,
      network: 'devnet',
      mint: MINT,
      maxAtomic: '1000',
    },
  });
}

void test('a re-quote that finds no funded channel is refused as a replacement and opens no deposit', async (t) => {
  await emptyHome(t);
  const signal = new AbortController().signal;
  await assert.rejects(
    manager().checkChannel(quote(), signal, undefined, false, false, true),
    (failure: unknown) =>
      failure instanceof UnsentSellerChoiceError &&
      failure.code === SESSION_CODES.REPLACEMENT_REQUIRED,
  );
});

void test('the same missing channel is not refused on the first quote, which may open its own deposit', async (t) => {
  await emptyHome(t);
  const signal = new AbortController().signal;
  await manager().checkChannel(quote(), signal, undefined, false, false, false);
});
