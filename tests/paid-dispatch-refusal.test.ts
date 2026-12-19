import assert from 'node:assert/strict';
import test from 'node:test';

import { FREE_BUYER_STARTUP } from '@gyblos/buyer/constants';
import type { FreeBuyerDependencies } from '@gyblos/buyer/free-execution';
import type { ChatRequestDispatch } from '@gyblos/buyer/model-routes';
import { delegatedFreeResends } from '@gyblos/buyer/quote-selection';
import type { SessionState } from '@gyblos/buyer/session-manager';
import { refusals } from '@gyblos/buyer/session-retirement';
import { routePorts } from '@gyblos/buyer/session-startup-ports';
import { CONFIG_ASSET_LABELS } from '@gyblos/config/constants';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-routing';
import { ROLE_CONFIG_SCHEMA_VERSION } from '@gyblos/node/constants';
import type { RoleConfig } from '@gyblos/node/roles';
import { P2P_ROLES, REASONING_LEVELS } from '@gyblos/protocol/constants';

import {
  batchConversation,
  CONVERSATION_INPUT,
} from './support/batch-conversation';
import { selectionFixture } from './support/buyer-selection';

type ReasoningLevel = (typeof REASONING_LEVELS)[keyof typeof REASONING_LEVELS];

async function refusedBeforeManager(
  t: test.TestContext,
  requestReasoning: ReasoningLevel,
  quoteReasoning: ReasoningLevel,
) {
  const run = await selectionFixture();
  t.after(() => run.wire.close());
  const f = await batchConversation();
  t.after(f.close);
  const base = await f.quote(1);
  const nodeId = base.offer.nodeId;
  const quote = {
    ...base,
    offer: { ...base.offer, reasoning: quoteReasoning },
  };
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const role: RoleConfig = {
    schemaVersion: ROLE_CONFIG_SCHEMA_VERSION,
    rpcUrl: 'http://127.0.0.1:1',
    mint: base.offer.mint,
    assetLabel: CONFIG_ASSET_LABELS.TEST_TOKEN,
    nodeId: '12'.repeat(32),
    role: P2P_ROLES.BUYER,
    buyer: base.offer.buyer,
  };
  const request = {
    ...run.config.request,
    maxTokens: 10,
    reasoning: requestReasoning,
    lowestReasoning: null,
    network: base.offer.network,
    asset: base.offer.mint,
  };
  let reached = false;
  const dependencies: FreeBuyerDependencies = {
    select: async () => ({ nodeId, quote }),
    execute: async () => {
      throw new Error('the free port is not used by this test');
    },
  };
  const manager = {
    preflight: async () => {},
    checkChannel: async () => {},
    execute: async (): Promise<never> => {
      reached = true;
      throw new UnsentSellerBusyError(nodeId);
    },
    unresolved: async () => false,
    pinned: async () => ({ blocker: null, channelRemainingAtomic: null }),
    retired: async () => ({ blocker: null, channelRemainingAtomic: null }),
  };
  const ports = routePorts({
    context: {
      prepared: { config: { ...run.config, request } },
      role,
      dependencies,
    },
    manager,
    state,
    request,
    input: CONVERSATION_INPUT,
    permission: undefined,
    onDelta: undefined,
    model: { selection: request.selection, maxTokens: 10, dispatch },
    onUnfit: () => {},
    retries: delegatedFreeResends(false),
    long: refusals(state, {}),
    select: async () => ({ nodeId, quote }),
  });
  await assert.rejects(
    ports.paid({ nodeId, quote }, new AbortController().signal, () => {}),
    (error: unknown) =>
      error instanceof Error &&
      'reason' in error &&
      error.reason === FREE_BUYER_STARTUP.REASONING,
  );
  assert.equal(reached, false);
}

void test('a paid attempt with a non-off reasoning level is refused before the session manager is reached', async (t) => {
  await refusedBeforeManager(t, REASONING_LEVELS.HIGH, REASONING_LEVELS.OFF);
});

void test('a paid attempt whose quote offers a non-off reasoning level is refused before the session manager is reached', async (t) => {
  await refusedBeforeManager(t, REASONING_LEVELS.OFF, REASONING_LEVELS.HIGH);
});
