import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import {
  guardConfirmedListing,
  type ListingGuard,
} from '@gyblos/buyer/confirmed-listing';
import {
  FREE_BUYER_CODES,
  FREE_BUYER_STARTUP,
  PAID_BUYER_CODES,
} from '@gyblos/buyer/constants';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { UnpricedSellerError } from '@gyblos/buyer/listing-record';
import { listingRenewal } from '@gyblos/buyer/listing-renewal';
import type { ConfirmedListing } from '@gyblos/buyer/selection-config';
import type { SessionState } from '@gyblos/buyer/session-manager';
import {
  prepareSellerChannel,
  prepareWinner,
} from '@gyblos/buyer/session-prepare';
import {
  overbilledPort,
  RetiredSellerChannel,
} from '@gyblos/buyer/session-retirement';
import { sessionSelection } from '@gyblos/buyer/session-startup-ports';
import { welcomeRoute } from '@gyblos/buyer/welcome-execution';
import { MAINNET, MAINNET_USDC } from '@gyblos/config';
import { BUYER_SESSION_DEFAULT_POLICY } from '@gyblos/config/batch-session';
import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import { PaidBuyerError } from '@gyblos/node/buyer-paid-error';
import { OVERBILLED_KINDS } from '@gyblos/node/constants';
import { setupRole } from '@gyblos/node/roles';
import {
  CONTROL_METERING_MODES,
  FREE_CHAT_ROLES,
  P2P_ROLES,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';
import type { InferenceOfferV2 } from '@gyblos/protocol/control-types';
import {
  PaymentSessionError,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';

import { batchConversation } from './support/batch-conversation';
import { memoryEndpoint } from './support/memory-endpoint';
import {
  empty,
  FIRST,
  listing,
  renewalRig,
  SECOND,
} from './support/renewal-rig';

type Terms = Parameters<typeof prepareWinner>[3];
const PAID_REQUEST = {
  maxTokens: 10,
  reasoning: REASONING_LEVELS.OFF,
  lowestReasoning: null,
  network: MAINNET,
  asset: MAINNET_USDC,
} as unknown as Terms['request'];
const PAID_ROLE = { mint: MAINNET_USDC } as unknown as Terms['role'];

async function preparing(
  t: { after(run: () => Promise<void>): void },
  check: () => Promise<unknown> = async () => false,
  patchOrLoadMeter:
    Partial<InferenceOfferV2> | ((model?: string) => Promise<undefined>) = {},
) {
  const patch = typeof patchOrLoadMeter === 'function' ? {} : patchOrLoadMeter;
  const loadMeter: (model?: string) => Promise<undefined> =
    typeof patchOrLoadMeter === 'function'
      ? patchOrLoadMeter
      : async () => undefined;
  const f = await batchConversation();
  t.after(f.close);
  const signed = await f.quote(1, patch);
  const quote = {
    ...signed,
    offer: { ...signed.offer, network: MAINNET, mint: MAINNET_USDC },
  };
  const calls: string[] = [];
  const models: Array<string | undefined> = [];
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const manager: Parameters<typeof prepareWinner>[0] = {
    preparePaidChat: async (model) => {
      models.push(model);
      return loadMeter(model);
    },
    checkChannel: async () => {
      calls.push('check');
      return check();
    },
    prepare: async () => {
      calls.push('prepare');
      return true;
    },
  };
  const winner = { nodeId: quote.offer.nodeId, quote };
  const run = (
    maxAtomic = '1000',
    checkSession?: () => Promise<boolean>,
    guard?: ListingGuard,
    offered = quote,
  ) =>
    prepareWinner(
      manager,
      state,
      { ...winner, quote: offered },
      { request: { ...PAID_REQUEST, maxAtomic }, role: PAID_ROLE },
      new AbortController().signal,
      checkSession,
      guard,
    );
  return { quote, winner, calls, models, state, run };
}

void test('a preparation passes the same channel check as a question before it deposits', async (t) => {
  const { quote, calls, models, run } = await preparing(t);
  assert.equal(await run(), true);
  assert.deepEqual(calls, ['check', 'prepare']);
  assert.deepEqual(models, [quote.offer.selection.modelId]);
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
  overbilledPort(state).onOverbilled(
    quote.offer.nodeId,
    OVERBILLED_KINDS.IMPOSSIBLE,
  );
  await assert.rejects(run(), RetiredSellerChannel);
  assert.deepEqual(calls, []);
});

void test('a quote with a token count the buyer never pays on prepares nothing', async (t) => {
  const { quote, calls, run } = await preparing(t);
  const declared = {
    ...quote,
    offer: {
      ...quote.offer,
      meteringMode: CONTROL_METERING_MODES.DECLARED,
    },
  };
  await assert.rejects(run('1000', undefined, undefined, declared), {
    reason: FREE_BUYER_STARTUP.PAID_MODEL,
  });
  assert.deepEqual(calls, []);
});

void test('a missing token counter stops the preparation of a recounted quote before any deposit', async (t) => {
  const { calls, run } = await preparing(t, undefined, async () => {
    throw new PaidBuyerError(PAID_BUYER_CODES.TOKENIZER);
  });
  await assert.rejects(run(), { code: PAID_BUYER_CODES.TOKENIZER });
  assert.deepEqual(calls, []);
});

void test('a free quote needs no token counter to be told apart from a paid one', async (t) => {
  const { quote, calls, run } = await preparing(t, undefined, async () =>
    assert.fail('a free quote loads no token counter'),
  );
  const free = {
    ...quote,
    offer: {
      ...quote.offer,
      prices: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
    },
  };
  await run('1000', undefined, undefined, free);
  assert.deepEqual(calls, ['check', 'prepare']);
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

void test('a confirmed price that changes during the channel check stops the preparation before any deposit', async (t) => {
  let inputAtomicPerMtok = '';
  const { quote, winner, calls, run } = await preparing(t, async () => {
    inputAtomicPerMtok = '1';
    return false;
  });
  const { owner, nodeId, selection, prices } = quote.offer;
  inputAtomicPerMtok = prices.inputAtomicPerMtok;
  const guard: ListingGuard = {
    accept: false,
    pinned: true,
    read: async () => [
      {
        owner,
        nodeId,
        modelId: selection.modelId,
        inputAtomicPerMtok,
        outputAtomicPerMtok: prices.outputAtomicPerMtok,
      },
    ],
    record: async () => assert.fail('nothing new to confirm'),
    held: new Map(),
  };
  await guardConfirmedListing(guard, winner);
  await assert.rejects(run('1000', undefined, guard), {
    code: SESSION_CODES.PRICE_CHANGED,
  });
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

void test('a preparation whose seller has no listed price yet reads the index once more', async (t) => {
  const rig = await renewalRig(t, (run) => [listing(run)]);
  await rig.select();
  const { context } = unlistedContext(t, rig, rig.config);
  const now = rig.run.context.now();
  t.mock.method(Date, 'now', () => now);
  const pages = [empty, listing(rig.run)];
  t.mock.method(globalThis, 'fetch', async () => pages.shift()!());
  const recorded: ConfirmedListing[] = [];
  const refused: unknown = await prepareSellerChannel(
    { ...context, endpoint: memoryEndpoint(rig.run) },
    {
      readListings: async () => recorded,
      recordListing: async (row) => recorded.push(row),
    },
    {} as Parameters<typeof prepareSellerChannel>[2],
    { selections: new Map(), sending: new Map() },
    { nodeId: rig.run.catalog.nodeId },
    AbortSignal.timeout(10_000),
  ).catch((error: unknown) => error);
  assert.equal(refused instanceof UnpricedSellerError, false, String(refused));
  assert.deepEqual(
    recorded.map(({ nodeId }) => nodeId),
    [rig.run.catalog.nodeId],
  );
  assert.deepEqual(pages, []);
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
