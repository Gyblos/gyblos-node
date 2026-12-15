import assert from 'node:assert/strict';
import test from 'node:test';

import type { FreeBuyerDependencies } from '@gyblos/buyer/free-execution';
import type { ChatRequestDispatch } from '@gyblos/buyer/model-routes';
import { delegatedFreeResends } from '@gyblos/buyer/quote-selection';
import type { SessionState } from '@gyblos/buyer/session-manager';
import { refusals } from '@gyblos/buyer/session-retirement';
import { routePorts } from '@gyblos/buyer/session-startup-ports';
import { CONFIG_ASSET_LABELS } from '@gyblos/config/constants';
import { ExpiredFundedQuoteError } from '@gyblos/node/batch-buyer';
import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { ROLE_CONFIG_SCHEMA_VERSION } from '@gyblos/node/constants';
import type { RoleConfig } from '@gyblos/node/roles';
import { P2P_ROLES, REASONING_LEVELS } from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import {
  batchConversation,
  CONVERSATION_INPUT,
} from './support/batch-conversation';
import { selectionFixture } from './support/buyer-selection';

void test('routePorts: a re-quote the wallet cannot cover ends with the shortfall, with no second send and every route pinned to the same seller', async (t) => {
  const run = await selectionFixture();
  t.after(() => run.wire.close());
  const f = await batchConversation();
  t.after(f.close);
  const first = await f.quote(1);
  const second = await f.quote(2);
  const nodeId = first.offer.nodeId;
  const shortfall = {
    required_atomic: '2',
    balance_atomic: '1',
    network: first.offer.network,
    mint: first.offer.mint,
    deposit_address: 'test-deposit-address',
  };
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const role: RoleConfig = {
    schemaVersion: ROLE_CONFIG_SCHEMA_VERSION,
    rpcUrl: 'http://127.0.0.1:1',
    mint: first.offer.mint,
    assetLabel: CONFIG_ASSET_LABELS.TEST_TOKEN,
    nodeId: '12'.repeat(32),
    role: P2P_ROLES.BUYER,
    buyer: first.offer.buyer,
  };
  const request = {
    ...run.config.request,
    maxTokens: 10,
    reasoning: REASONING_LEVELS.OFF,
    lowestReasoning: null,
    network: first.offer.network,
    asset: first.offer.mint,
  };
  const dependencies: FreeBuyerDependencies = {
    select: async () => ({ nodeId, quote: second }),
    execute: async () => {
      throw new Error('the free path is not used');
    },
  };
  const routes: { pinnedNodeId?: string; waitingFor?: string }[] = [];
  const executed: string[] = [];
  const manager = {
    preflight: async (quote: typeof first) => {
      if (quote.offer.requestId === second.offer.requestId)
        throw new InsufficientWalletBalanceError(shortfall);
    },
    checkChannel: async () => {},
    execute: async (quote: typeof first): Promise<never> => {
      executed.push(quote.offer.requestId);
      throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
    },
    unresolved: async () => false,
    pinned: async () => ({ blocker: null, channelRemainingAtomic: null }),
    retired: async () => ({ blocker: null, channelRemainingAtomic: null }),
  };
  const ports = routePorts({
    context: {
      prepared: {
        config: {
          ...run.config,
          request,
          discovery: { ...run.config.discovery!, paidAuto: true as const },
        },
      },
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
    select: async (_excluded, _signal, route) => {
      routes.push(route);
      return { nodeId, quote: second };
    },
  });
  await assert.rejects(
    ports.paid(
      { nodeId, quote: first },
      new AbortController().signal,
      () => {},
    ),
    (failure: unknown) =>
      failure instanceof InsufficientWalletBalanceError &&
      failure.shortfall === shortfall &&
      !(failure instanceof UnsentSellerChoiceError),
  );
  assert.equal(executed.length, 1);
  assert.ok(routes.length >= 1);
  assert.ok(routes.every((route) => route.pinnedNodeId === nodeId));
});
