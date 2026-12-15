import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import type { FreeBuyerDependencies } from '@gyblos/buyer/free-execution';
import type { ChatRequestDispatch } from '@gyblos/buyer/model-routes';
import { delegatedFreeResends } from '@gyblos/buyer/quote-selection';
import type { SessionState } from '@gyblos/buyer/session-manager';
import { refusals } from '@gyblos/buyer/session-retirement';
import { routePorts } from '@gyblos/buyer/session-startup-ports';
import { CONFIG_ASSET_LABELS } from '@gyblos/config/constants';
import { ExpiredFundedQuoteError } from '@gyblos/node/batch-buyer';
import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import {
  UnsentLongRequestError,
  UnsentSellerChoiceError,
} from '@gyblos/node/buyer-session';
import { ROLE_CONFIG_SCHEMA_VERSION } from '@gyblos/node/constants';
import type { RoleConfig } from '@gyblos/node/roles';
import { P2P_ROLES, REASONING_LEVELS } from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  batchConversation,
  CONVERSATION_INPUT,
} from './support/batch-conversation';
import { selectionFixture } from './support/buyer-selection';

type RoutedPorts = Parameters<typeof routePorts>[0];
type Setup = Awaited<ReturnType<typeof routeSetup>>;

async function routeSetup(t: TestContext) {
  const run = await selectionFixture();
  t.after(() => run.wire.close());
  const f = await batchConversation();
  t.after(f.close);
  const first = await f.quote(1);
  const second = await f.quote(2);
  const request = {
    ...run.config.request,
    maxTokens: 10,
    reasoning: REASONING_LEVELS.OFF,
    lowestReasoning: null,
    network: first.offer.network,
    asset: first.offer.mint,
  };
  const role: RoleConfig = {
    schemaVersion: ROLE_CONFIG_SCHEMA_VERSION,
    rpcUrl: 'http://127.0.0.1:1',
    mint: first.offer.mint,
    assetLabel: CONFIG_ASSET_LABELS.TEST_TOKEN,
    nodeId: '12'.repeat(32),
    role: P2P_ROLES.BUYER,
    buyer: first.offer.buyer,
  };
  const dependencies: FreeBuyerDependencies = {
    select: async () => ({ nodeId: first.offer.nodeId, quote: second }),
    execute: async () => {
      throw new Error('the free path is not used');
    },
  };
  return {
    run,
    first,
    second,
    nodeId: first.offer.nodeId,
    request,
    role,
    dependencies,
  };
}

function portsFor(
  setup: Setup,
  manager: RoutedPorts['manager'],
  model: NonNullable<RoutedPorts['model']>,
  state: SessionState,
  routes: { pinnedNodeId?: string; waitingFor?: string }[],
) {
  const { run, second, nodeId, request, role, dependencies } = setup;
  return routePorts({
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
    model,
    onUnfit: () => {},
    retries: delegatedFreeResends(false),
    long: refusals(state, {}),
    select: async (_excluded, _signal, route) => {
      routes.push(route);
      return { nodeId, quote: second };
    },
  });
}

void test('routePorts: a re-quote the wallet cannot cover ends with the shortfall, with no second send and every route pinned to the same seller', async (t) => {
  const setup = await routeSetup(t);
  const { first, second, nodeId } = setup;
  const shortfall = {
    required_atomic: '2',
    balance_atomic: '1',
    network: first.offer.network,
    mint: first.offer.mint,
    deposit_address: 'test-deposit-address',
  };
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const executed: string[] = [];
  const routes: { pinnedNodeId?: string; waitingFor?: string }[] = [];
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
  await assert.rejects(
    portsFor(
      setup,
      manager,
      { selection: setup.request.selection, maxTokens: 10, dispatch },
      state,
      routes,
    ).paid({ nodeId, quote: first }, new AbortController().signal, () => {}),
    (failure: unknown) =>
      failure instanceof InsufficientWalletBalanceError &&
      failure.shortfall === shortfall &&
      !(failure instanceof UnsentSellerChoiceError),
  );
  assert.equal(executed.length, 1);
  assert.ok(routes.length >= 1);
  assert.ok(routes.every((route) => route.pinnedNodeId === nodeId));
});

void test('routePorts: a re-quoted attempt does not inherit the replacement consent of the first attempt', async (t) => {
  const setup = await routeSetup(t);
  const { first, nodeId } = setup;
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const consent: boolean[] = [];
  const manager: RoutedPorts['manager'] = {
    preflight: async () => {},
    checkChannel: async (_quote, _signal, _intent, _delegated, confirmed) => {
      consent.push(confirmed === true);
    },
    execute: async (quote): Promise<never> => {
      if (quote.offer.requestId === first.offer.requestId)
        throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
      throw new Error('stop after the re-quoted attempt');
    },
    unresolved: async () => false,
    pinned: async () => ({ blocker: null, channelRemainingAtomic: null }),
    retired: async () => ({ blocker: null, channelRemainingAtomic: null }),
  };
  await assert.rejects(
    portsFor(
      setup,
      manager,
      {
        selection: setup.request.selection,
        maxTokens: 10,
        dispatch,
        replacementConfirmed: true,
      },
      state,
      [],
    ).paid({ nodeId, quote: first }, new AbortController().signal, () => {}),
    (failure: unknown) =>
      failure instanceof Error &&
      failure.message === 'stop after the re-quoted attempt',
  );
  assert.deepEqual(consent, [true, false]);
});

void test('routePorts: a long request refused on the re-quoted attempt ends as UNAVAILABLE and is not rerouted after the deposit', async (t) => {
  const setup = await routeSetup(t);
  const { first, nodeId } = setup;
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const manager: RoutedPorts['manager'] = {
    preflight: async () => {},
    checkChannel: async () => {},
    execute: async (quote): Promise<never> => {
      if (quote.offer.requestId === first.offer.requestId)
        throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
      throw new UnsentLongRequestError(nodeId, new Error('refused'));
    },
    unresolved: async () => false,
    pinned: async () => ({ blocker: null, channelRemainingAtomic: null }),
    retired: async () => ({ blocker: null, channelRemainingAtomic: null }),
  };
  await assert.rejects(
    portsFor(
      setup,
      manager,
      { selection: setup.request.selection, maxTokens: 10, dispatch },
      state,
      [],
    ).paid({ nodeId, quote: first }, new AbortController().signal, () => {}),
    (failure: unknown) =>
      failure instanceof UnsentSellerChoiceError &&
      failure.code === SESSION_CODES.UNAVAILABLE,
  );
});
