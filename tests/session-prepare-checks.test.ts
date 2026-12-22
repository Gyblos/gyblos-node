import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { FREE_BUYER_CODES } from '@gyblos/buyer/constants';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { listingRenewal } from '@gyblos/buyer/listing-renewal';
import type { SessionState } from '@gyblos/buyer/session-manager';
import {
  prepareSellerChannel,
  prepareWinner,
} from '@gyblos/buyer/session-prepare';
import { RetiredSellerChannel } from '@gyblos/buyer/session-retirement';
import { sessionSelection } from '@gyblos/buyer/session-startup-ports';
import { welcomeRoute } from '@gyblos/buyer/welcome-execution';
import { MAINNET, MAINNET_USDC } from '@gyblos/config';
import { BUYER_SESSION_DEFAULT_POLICY } from '@gyblos/config/batch-session';
import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import { setupRole } from '@gyblos/node/roles';
import { FREE_CHAT_ROLES, P2P_ROLES } from '@gyblos/protocol/constants';
import {
  PaymentSessionError,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';

import { batchConversation } from './support/batch-conversation';
import { empty, FIRST, renewalRig, SECOND } from './support/renewal-rig';

async function preparing(
  t: { after(run: () => Promise<void>): void },
  check: () => Promise<unknown> = async () => false,
) {
  const f = await batchConversation();
  t.after(f.close);
  const quote = await f.quote(1);
  const calls: string[] = [];
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const manager: Parameters<typeof prepareWinner>[0] = {
    checkChannel: async () => {
      calls.push('check');
      return check();
    },
    prepare: async () => {
      calls.push('prepare');
      return true;
    },
  };
  const run = (maxAtomic = '1000', checkSession?: () => Promise<boolean>) =>
    prepareWinner(
      manager,
      state,
      { nodeId: quote.offer.nodeId, quote },
      maxAtomic,
      new AbortController().signal,
      checkSession,
    );
  return { quote, calls, state, run };
}

void test('a preparation passes the same channel check as a question before it deposits', async (t) => {
  const { calls, run } = await preparing(t);
  assert.equal(await run(), true);
  assert.deepEqual(calls, ['check', 'prepare']);
});

void test('a channel check refusal stops the preparation before any deposit', async (t) => {
  const { calls, run } = await preparing(t, async () => {
    throw new PaymentSessionError(SESSION_CODES.CLOSED);
  });
  await assert.rejects(
    run(),
    (error) =>
      error instanceof PaymentSessionError &&
      error.code === SESSION_CODES.CLOSED,
  );
  assert.deepEqual(calls, ['check']);
});

void test('a seller the buyer stopped paying is never prepared', async (t) => {
  const { quote, calls, state, run } = await preparing(t);
  state.overbilled = new Set([quote.offer.nodeId]);
  await assert.rejects(run(), RetiredSellerChannel);
  assert.deepEqual(calls, []);
});

void test('paid answers switched off prepare nothing', async (t) => {
  const { calls, run } = await preparing(t);
  await assert.rejects(
    run('0'),
    (error) =>
      error instanceof PaymentSessionError &&
      error.code === SESSION_CODES.LIMIT,
  );
  assert.deepEqual(calls, []);
});

void test('sign-out during the channel check stops preparation before any deposit', async (t) => {
  const { calls, run } = await preparing(t);
  await assert.rejects(
    run('1000', async () => false),
    { code: FREE_BUYER_CODES.CANCELLED },
  );
  assert.deepEqual(calls, ['check']);
});

type RenewalRig = Awaited<ReturnType<typeof renewalRig>>;
function unlistedContext(
  t: TestContext,
  { home, run }: RenewalRig,
  config: RenewalRig['config'],
) {
  const limits: (string | null)[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request) => {
    limits.push(new URL(String(url)).searchParams.get('limit'));
    return empty();
  });
  const { buyer } = run.request.params;
  const context = {
    prepared: {
      config,
      identity: { verify: async () => ({ ok: true }) },
      discovery: home.state,
      stats: { rows: new Map(), save: async () => {} },
    },
    endpoint: {},
    relayOnly: false,
    role: { role: P2P_ROLES.BUYER, buyer },
    sessionAccess: {
      check: async () => true,
      valid: () => true,
      welcome: {
        required: async () => config.request.network === MAINNET,
        balance: async () => ({ grant: 'synthetic', valueUsdMicros: 1000 }),
      },
    },
    dependencies: { execute: async () => assert.fail('nothing was selected') },
  } as unknown as Parameters<typeof prepareSellerChannel>[0];
  return { buyer, context, limits };
}

void test('a preparation refused while its seller is unlisted reads the index once more', async (t) => {
  const rig = await renewalRig(t, () => [empty]);
  const { context, limits } = unlistedContext(t, rig, rig.config);
  await assert.rejects(
    prepareSellerChannel(
      context,
      {},
      {} as Parameters<typeof prepareSellerChannel>[2],
      { selections: new Map(), sending: new Map() },
      { nodeId: rig.run.catalog.nodeId },
      AbortSignal.timeout(10_000),
    ),
    FreeSelectionFailure,
  );
  assert.deepEqual(limits, [FIRST, SECOND]);
});

void test('a chosen seller missing from the index is reported to the request', async (t) => {
  const rig = await renewalRig(t, () => [empty]);
  const { catalog } = rig.run;
  const { buyer, context } = unlistedContext(t, rig, {
    ...rig.config,
    session: { ...BUYER_SESSION_DEFAULT_POLICY, withdrawDelaySeconds: 900 },
    request: { ...rig.config.request, maxAtomic: '1000' },
  });
  const { request } = context.prepared.config;
  const renewal = listingRenewal();
  const select = sessionSelection(
    context,
    {},
    buyer,
    () => request,
    { messages: [{ role: FREE_CHAT_ROLES.USER, content: 'hi' }], maxTokens: 5 },
    undefined,
    async () => undefined,
    {
      ...request.selection,
      owner: catalog.owner,
      nodeId: catalog.nodeId,
      contextTokens: 2048,
      ...request.priceCeilings,
      expiresAt: Date.now() + 60_000,
    },
    renewal,
  );
  const refused: unknown = await select(
    new Set(),
    AbortSignal.timeout(10_000),
    { priceCeilings: request.priceCeilings },
  ).catch((error: unknown) => error);
  assert.ok(refused instanceof FreeSelectionFailure);
  assert.equal(renewal.defers(refused), true);
});

void test('a welcome credit question refused while its seller is unlisted reads the index once more', async (t) => {
  const rig = await renewalRig(t, () => [empty]);
  const { request } = rig.config;
  const { context, buyer, limits } = unlistedContext(t, rig, {
    ...rig.config,
    discovery: { ...rig.config.discovery, open: true },
    request: {
      ...request,
      network: MAINNET,
      asset: MAINNET_USDC,
      maxAtomic: '1000',
      selection: { ...request.selection, modelId: WELCOME_NODES[0].id },
    },
  });
  await setupRole({ role: P2P_ROLES.BUYER, mint: MAINNET_USDC });
  const ask = welcomeRoute(
    context,
    {
      checkInterruptedQuestion: async () => {},
      checkBeforeExternalExecution: () => {},
    } as unknown as Parameters<typeof welcomeRoute>[1],
    buyer,
  );
  await assert.rejects(
    ask(
      {
        messages: [{ role: FREE_CHAT_ROLES.USER, content: 'hi' }],
        maxTokens: 5,
      },
      AbortSignal.timeout(10_000),
    ),
    FreeSelectionFailure,
  );
  assert.deepEqual(limits, [FIRST, SECOND]);
});
