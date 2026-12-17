import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { makeManager } from '@gyblos/buyer/session-manager';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { parseBuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import {
  MODEL_IDS,
  P2P_ROLES,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';

const LISTED = {
  inputAtomicPerMtok: '3744000',
  outputAtomicPerMtok: '18720000',
};
const ONE_USDC = '1000000';

function cast<T>(value: unknown): T {
  return value as T;
}

async function pickerVerdict(
  t: TestContext,
  depositAtomic: string,
  spentAtomic: string,
  whenExhausted: string,
) {
  const rig = await sessionRig({ depositAtomic });
  t.after(rig.dispose);
  await rig.open();
  await rig.serve(1, spentAtomic);
  const original = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = rig.root;
  t.after(() => {
    if (original === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = original;
  });
  const { terms } = rig;
  const now = rig.now();
  const choice = parseBuyerSellerChoice(
    {
      owner: terms.owner,
      nodeId: terms.sellerNodeId,
      modelId: MODEL_IDS.LLAMA_3_3_70B,
      variant: null,
      quantization: null,
      contextTokens: 2048,
      expiresAt: now + 60_000,
      ...LISTED,
    },
    now,
  );
  const context = cast<Parameters<typeof makeManager>[0]>({
    prepared: {
      config: {
        sellers: [{ nodeId: terms.sellerNodeId, owner: terms.owner }],
        pinnedNodeId: terms.sellerNodeId,
        discovery: { open: false },
        request: {
          network: terms.network,
          asset: terms.mint,
          maxAtomic: ONE_USDC,
          maxTokens: 64,
          reasoning: REASONING_LEVELS.OFF,
          priceCeilings: {
            inputAtomicPerMtok: '500000',
            outputAtomicPerMtok: '2000000',
          },
        },
        session: { depositAtomic, whenExhausted },
      },
    },
    role: {
      role: P2P_ROLES.BUYER,
      buyer: terms.buyer,
      mint: terms.mint,
      rpcUrl: 'http://127.0.0.1:1',
    },
    endpoint: {},
    relayOnly: false,
    dependencies: {},
    diagnostics: () => {},
  });
  const policy = cast<Parameters<typeof makeManager>[2]>({
    depositAtomic,
    lifetimeMs: 3_600_000,
    withdrawDelaySeconds: 900,
  });
  const state = cast<Parameters<typeof makeManager>[3]>({
    selections: new Map(),
    sending: new Map(),
    keysBlocked: async () => false,
  });
  const options = cast<Parameters<typeof makeManager>[1]>({
    channelClock: rig.now,
    observeChannel: async () => 'open',
  });
  const manager = makeManager(context, options, policy, state);
  return manager.inspectChannel(choice, new AbortController().signal);
}

void test('the desktop picker keeps a stop-mode channel usable when it covers the smallest next question', async (t) => {
  const result = await pickerVerdict(
    t,
    ONE_USDC,
    '40',
    CHANNEL_WHEN_EXHAUSTED.STOP,
  );
  assert.equal(result.blocker, null);
  assert.equal(result.channelRemainingAtomic, '999960');
});

void test('under ask-when-exhausted the desktop picker does not ask for a new deposit while the channel covers the smallest next question', async (t) => {
  const result = await pickerVerdict(
    t,
    ONE_USDC,
    '40',
    CHANNEL_WHEN_EXHAUSTED.ASK,
  );
  assert.equal(result.blocker, null);
  assert.equal(result.renewalDepositAtomic, undefined);
  assert.equal(result.channelRemainingAtomic, '999960');
});

void test('a channel that cannot cover the smallest next question still needs a replacement', async (t) => {
  const result = await pickerVerdict(
    t,
    '1000',
    '40',
    CHANNEL_WHEN_EXHAUSTED.STOP,
  );
  assert.equal(result.blocker, SESSION_CODES.REPLACEMENT_REQUIRED);
});
