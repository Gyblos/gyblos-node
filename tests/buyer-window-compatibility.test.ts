import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { selectWinner } from '@gyblos/buyer/free-selection';
import { selectAffordableAutoQuote } from '@gyblos/buyer/quote-selection';
import {
  createSessionPreflight,
  savedChannelWidth,
} from '@gyblos/buyer/session-requirements';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { UnsentSessionPreflightError } from '@gyblos/node/batch-buyer';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { CACHE_USAGE_OPTION } from '@gyblos/protocol/constants';
import { buildOfferQuery } from '@gyblos/protocol/control-requests';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';

import { batchOfferFixture } from './support/batch-iroh-offer';
import { sessionRig } from './support/batch-session';
import { selectionFixture } from './support/buyer-selection';
import { cached, rates } from './support/cached-price';
import { memoryEndpoint } from './support/memory-endpoint';

const { windowOption } = SESSION_BLOCKS;

async function buyerRig(t: TestContext, maxInFlight?: number) {
  const rig = await sessionRig({ maxInFlight });
  t.after(async () => {
    try {
      await rig.dispose();
    } finally {
      await rm(rig.root, { recursive: true, force: true });
    }
  });
  return rig;
}

for (const [blocks, width] of [
  [false, undefined],
  [true, undefined],
  [true, 3],
] as const)
  void test(
    'the buyer restores the saved protocol for /' +
      (width ? '7' : blocks ? '6' : '4'),
    async (t) => {
      const rig = await buyerRig(t, width);
      await rig.seller().open(await rig.buyer.open(undefined, blocks));
      const paths = batchPoolPathsIn({ GYBLOS_HOME: rig.root });
      const restored = savedChannelWidth(() => inspectBatchPool(paths));
      assert.equal(await restored(rig.terms.sellerNodeId), width ?? 1);
      assert.equal(await restored('c'.repeat(64)), undefined);
      assert.deepEqual(rig.calls, ['deposit']);
    },
  );

void test('an expired empty preparation no longer dictates the next channel profile', async (t) => {
  const rig = await buyerRig(t, 3);
  const { terms } = rig;
  const restored = savedChannelWidth(async () => [
    {
      terms,
      legacy: false,
      ready: true,
      requestId: null,
      uncertain: false,
      refundedAtomic: '0',
      stored: {
        terms,
        empty: true,
        blockWindow: 3,
        lastActivity: rig.now(),
        pending: false,
        recoverable: false,
        snapshot: rig.buyer.snapshot(),
      },
    },
  ]);
  let now = terms.expiresAt - 1;
  t.mock.method(Date, 'now', () => now);
  assert.equal(await restored(terms.sellerNodeId), 3);
  now++;
  assert.equal(await restored(terms.sellerNodeId), undefined);
  assert.deepEqual(rig.calls, []);
});

void test('a saved sequential channel negotiates cache prices without requesting a window on either quote', async (t) => {
  const f = await selectionFixture(
    false,
    (context) => ({
      ...context,
      blockWindow: 3,
      models: context.models.map((model) => ({
        ...model,
        cacheUsage: true,
        cachedInputAtomicPerMtok: cached.cachedInputAtomicPerMtok,
      })),
    }),
    undefined,
    rates,
  );
  t.after(() => f.wire.close());
  let saved: number | undefined = 1;
  const prepared = {
    config: f.config,
    discovery: undefined,
    stats: { rows: f.dependencies.stats, save: async () => {} },
  };
  const selection = {
    buyer: f.request.params.buyer,
    endpoint: memoryEndpoint(f),
    relayOnly: false,
    now: f.context.now,
    channelWidth: async (id: string) => {
      assert.equal(id, f.context.nodeId);
      return saved;
    },
  };
  const request = { ...f.config.request, priceCeilings: cached };
  for (const width of [1, 1, undefined, 3]) {
    saved = width;
    const { quote } = await selectWinner(
      prepared,
      selection,
      new Set(),
      t.signal,
      request,
    );
    const { offer } = quote;
    assert.deepEqual(offer.prices, cached);
    assert.deepEqual(
      offer.options,
      width === 1 ? [CACHE_USAGE_OPTION] : [CACHE_USAGE_OPTION, windowOption],
    );
    assert.equal(offer.blockWindow, width === 1 ? undefined : 3);
  }
  const options = ['future_option', windowOption];
  const explicit = buildOfferQuery(
    f.request.requestId,
    { ...f.request.params, priceCeilings: cached, options },
    undefined,
    true,
    false,
  );
  assert.deepEqual(explicit.params.options, [...options, CACHE_USAGE_OPTION]);
});

void test('a saved window requires a matching signed width before paid admission, including tool turns', async (t) => {
  const rig = await buyerRig(t);
  const f = await batchOfferFixture(rig.terms, rig.owner, rig.now);
  const plain = await f.quote(1);
  const matching = await f.quote(2, {
    options: [windowOption],
    blockWindow: 3,
  });
  const changed = await f.quote(3, { options: [windowOption], blockWindow: 4 });
  t.mock.method(Date, 'now', () => matching.offer.issuedAt);
  let width = 3;
  const preflight = createSessionPreflight(
    async () => f.meter,
    {
      depositAtomic: '1000000',
      lifetimeMs: 3600000,
      withdrawDelaySeconds: 900,
    },
    () => matching.offer.buyerNodeId,
    undefined,
    async () => width,
  );
  const tools = {
    ...f.input,
    tools: [{ name: 'get_time', parameters: '{"type":"object"}' }],
  };
  const unsupported = (error: unknown) =>
    error instanceof UnsentSessionPreflightError &&
    error.code === PAID_EXECUTION_CODES.UNSUPPORTED;
  await assert.rejects(preflight(plain, f.input, t.signal), unsupported);
  await assert.rejects(preflight(plain, tools, t.signal), unsupported);
  await assert.rejects(preflight(changed, f.input, t.signal), unsupported);
  await assert.rejects(preflight(matching, tools, t.signal), unsupported);
  await preflight(matching, f.input, t.signal);
  width = 1;
  await assert.rejects(preflight(matching, f.input, t.signal), unsupported);
  await preflight(plain, f.input, t.signal);
  assert.deepEqual(rig.calls, []);
});

void test('Auto skips a seller with an incompatible window before attempting the question', async (t) => {
  const rig = await buyerRig(t);
  const f = await batchOfferFixture(rig.terms, rig.owner, rig.now);
  const first = await f.quote(1);
  const second = await f.quote(2, { nodeId: 'c'.repeat(64) });
  t.mock.method(Date, 'now', () => first.offer.issuedAt);
  const preflight = createSessionPreflight(
    async () => f.meter,
    {
      depositAtomic: '1000000',
      lifetimeMs: 3600000,
      withdrawDelaySeconds: 900,
    },
    () => first.offer.buyerNodeId,
    undefined,
    async (id: string) => (id === first.offer.nodeId ? 3 : undefined),
  );
  const winner = await selectAffordableAutoQuote(
    new Set(),
    t.signal,
    async (skip) => {
      const quote = skip.has(first.offer.nodeId) ? second : first;
      return { nodeId: quote.offer.nodeId, quote };
    },
    (quote) => preflight(quote, f.input, t.signal),
  );
  assert.equal(winner.nodeId, second.offer.nodeId);
  assert.deepEqual(rig.calls, []);
});
