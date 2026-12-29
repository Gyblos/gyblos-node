import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { generateKeyPairSigner } from '@solana/kit';

import { createBuyerControlClient } from '@gyblos/buyer/control';
import {
  fallbackPriceCeilings,
  parseBuyerRoutingPolicy,
} from '@gyblos/core/buyer-routing';
import {
  BUYER_BUSY_POLICIES,
  BUYER_ROUTING_CODES,
  PRICE_GUARD_VERDICTS,
} from '@gyblos/core/constants';
import {
  acceptControlQuote,
  createControlQuote,
} from '@gyblos/core/control-quotes';
import { priceGuard, withinPinnedMargin } from '@gyblos/core/price-guard';
import { listingFitsBudget } from '@gyblos/core/seller-selection';
import type { BuyerQuoteWinner } from '@gyblos/node/buyer-quote-execution';
import {
  createBuyerRouter,
  UnsentSellerBusyError,
} from '@gyblos/node/buyer-routing';
import { prepareSellerControl } from '@gyblos/node/control-startup';
import {
  CACHE_USAGE_OPTION,
  CONTROL_CODES,
  OFFER_PRICING_KINDS,
  PROMO_CODE,
  PUBLIC_RECORD_KINDS,
  REASONING_LEVELS,
  REQUEST_OPTIONS,
} from '@gyblos/protocol/constants';
import { parseOfferQuery } from '@gyblos/protocol/control-requests';
import { parseOfferV2, signOfferV2 } from '@gyblos/protocol/offer-v2';
import { signPromoCode } from '@gyblos/protocol/promo-code';
import { signPublicV2 } from '@gyblos/protocol/public-v2';

import { selectionFixture } from './support/buyer-selection';
import { controlFixture } from './support/control-fixture';
import { controlLoopback } from './support/control-loopback';
import { strictPriceSeller } from './support/older-seller';
import {
  PUBLIC_TEST_NOW,
  PUBLIC_TEST_OWNER,
  publicFixture,
} from './support/public-records';
import { fakeLiveOffer } from './support/seller-offers';

const rates = { inputAtomicPerMtok: '100000', outputAtomicPerMtok: '200000' };
const cached = { ...rates, cachedInputAtomicPerMtok: '20000' };
const forbidden = { code: CONTROL_CODES.POLICY };

async function fixtureWithPrice() {
  const fixture = await controlFixture(false, rates);
  fixture.context.models = fixture.context.models.map((model) => ({
    ...model,
    cacheUsage: true,
    cachedInputAtomicPerMtok: '20000',
  }));
  fixture.request.params.options = [CACHE_USAGE_OPTION];
  return fixture;
}

void test('automatic cache negotiation accepts an older seller and asks a new one for measured reads', async (t) => {
  for (const cacheUsage of [false, true]) {
    const seller = await selectionFixture(
      false,
      (context) => ({
        ...context,
        models: context.models.map((model) => ({
          ...model,
          cacheUsage,
          cachedInputAtomicPerMtok: '0',
        })),
      }),
      undefined,
      rates,
    );
    t.after(() => seller.wire.close());
    const {
      buyerNodeId: _node,
      catalogDigest: _digest,
      ...params
    } = seller.request.params;
    const { offer } = await seller.client.requestOffer(params);
    assert.deepEqual(
      offer.options,
      cacheUsage ? [CACHE_USAGE_OPTION] : undefined,
    );
    assert.deepEqual(
      offer.prices,
      cacheUsage ? { ...rates, cachedInputAtomicPerMtok: '0' } : rates,
    );
  }
});

void test('an earlier buyer sees only base rates and cannot receive or request unnegotiated terms', async () => {
  const { request, context, ownerSigner, trust } = await fixtureWithPrice();
  delete request.params.options;
  const signed = await createControlQuote(request, context, ownerSigner);
  const verified = await acceptControlQuote(signed, request, trust());
  assert.equal(verified.options, undefined);
  assert.deepEqual(verified.prices, rates);
  assert.throws(() => parseOfferV2({ ...verified, prices: cached }), {
    code: CONTROL_CODES.INVALID,
  });
  assert.throws(
    () =>
      parseOfferQuery({
        ...request,
        params: { ...request.params, priceCeilings: cached },
      }),
    { code: CONTROL_CODES.INVALID },
  );
});

void test('an omitted cache price can still negotiate measurement', async () => {
  const { request, context, ownerSigner, trust } = await fixtureWithPrice();
  context.models = context.models.map(
    ({ cachedInputAtomicPerMtok: _rate, ...model }) => model,
  );
  const signed = await createControlQuote(request, context, ownerSigner);
  const verified = await acceptControlQuote(signed, request, trust());
  assert.deepEqual(verified.options, [CACHE_USAGE_OPTION]);
  assert.deepEqual(verified.prices, rates);
});

void test('coupons reduce all three rates and buyers refuse even re-signed cache rate removal', async () => {
  const { request, context, ownerSigner, trust } = await fixtureWithPrice();
  request.params.priceCeilings = {
    ...cached,
    cachedInputAtomicPerMtok: '10000',
  };
  request.params.promoCode = await signPromoCode(
    {
      version: PROMO_CODE.version,
      owner: context.owner,
      nonce: 'ab'.repeat(PROMO_CODE.nonceBytes),
      expiresAt: context.now() + 60_000,
      discountBps: 5000,
    },
    ownerSigner,
  );
  const signed = await createControlQuote(request, context, ownerSigner);
  const verified = await acceptControlQuote(signed, request, trust());
  const normal = { inputAtomicPerMtok: '50000', outputAtomicPerMtok: '100000' };
  assert.deepEqual(verified.prices, {
    ...normal,
    cachedInputAtomicPerMtok: '10000',
  });
  for (const prices of [
    normal,
    { ...normal, cachedInputAtomicPerMtok: '10001' },
  ]) {
    const tampered = await signOfferV2({ ...verified, prices }, ownerSigner);
    await assert.rejects(
      acceptControlQuote(tampered, request, trust()),
      forbidden,
    );
  }
});

void test('fallback ceilings keep the cache rate the user set, never the one a seller quoted', () => {
  const policy = parseBuyerRoutingPolicy();
  assert.deepEqual(fallbackPriceCeilings(policy, cached, rates), rates);
  assert.deepEqual(fallbackPriceCeilings(policy, rates, cached), cached);
  const lower = { ...cached, cachedInputAtomicPerMtok: '1' };
  assert.deepEqual(fallbackPriceCeilings(policy, lower, cached), cached);
});

async function olderSeller(
  t: TestContext,
  free: boolean,
  listed: typeof rates | undefined,
  asked: unknown[] = [],
) {
  const seller = await selectionFixture(
    free,
    undefined,
    strictPriceSeller(asked),
    listed,
  );
  t.after(() => seller.wire.close());
  const {
    buyerNodeId: _node,
    catalogDigest: _digest,
    ...params
  } = seller.request.params;
  return { seller, params, asked };
}

const HALF = { inputAtomicPerMtok: '50000', outputAtomicPerMtok: '100000' };

for (const [name, free, listed] of [
  ['half the price', false, HALF],
  ['free', true, undefined],
] as const)
  void test(`a busy seller with a private cache rate leaves the question to an older one that is ${name}`, async (t) => {
    const { seller, params, asked } = await olderSeller(t, free, listed);
    const { request, context, ownerSigner } = await fixtureWithPrice();
    const busy = await createControlQuote(request, context, ownerSigner);
    assert.equal(busy.offer.prices.cachedInputAtomicPerMtok, '20000');
    const first = busy.offer.nodeId;
    const router = createBuyerRouter({
      now: context.now,
      policy: parseBuyerRoutingPolicy(),
      priceCeilings: rates,
      unresolved: async () => false,
      reference: async () => undefined,
    });
    t.after(router.close);
    const answered = async ({ nodeId }: BuyerQuoteWinner) => nodeId;
    const { result } = await router.execute(
      {
        select: async (excluded, signal, { priceCeilings }) => {
          if (!excluded.has(first)) return { nodeId: first, quote: busy };
          const quote = await seller.client.requestOffer(
            { ...params, priceCeilings },
            signal,
          );
          return { nodeId: 'older', quote };
        },
        free: answered,
        paid: async (winner) => {
          if (winner.nodeId === first) throw new UnsentSellerBusyError(first);
          return answered(winner);
        },
      },
      AbortSignal.timeout(3000),
    );
    assert.equal(result, 'older');
    assert.equal(asked.length, 1);
  });

void test('an older seller is asked once more within the cache ceiling the user set', async (t) => {
  for (const [extra, cap, accepted] of [
    [{}, '50000', true],
    [{ longInput: true as const }, '50000', true],
    [{ options: [REQUEST_OPTIONS.TEMPERATURE] }, '50000', true],
    [{}, '49999', false],
  ] as const) {
    const { seller, params, asked } = await olderSeller(t, false, HALF);
    const terms = {
      ...params,
      ...extra,
      priceCeilings: { ...rates, cachedInputAtomicPerMtok: cap },
    };
    const pending = seller.client.requestOffer(
      terms as Parameters<typeof seller.client.requestOffer>[0],
    );
    if (accepted) assert.deepEqual((await pending).offer.prices, HALF);
    else await assert.rejects(pending, forbidden);
    assert.equal(asked.length, 2);
    const { priceCeilings, ...rest } = asked[1] as typeof terms;
    assert.deepEqual(priceCeilings, { ...rates, inputAtomicPerMtok: cap });
    assert.deepEqual(
      Object.keys(extra).filter((field) => Object.hasOwn(rest, field)),
      Object.keys(extra),
    );
  }
});

void test('an older seller without a cache ceiling is asked only once', async (t) => {
  const { seller, params, asked } = await olderSeller(t, false, HALF);
  await seller.client.requestOffer({ ...params, priceCeilings: rates });
  assert.equal(asked.length, 1);
});

for (const [rate, answers] of [
  ['20000', true],
  ['20001', false],
] as const)
  void test(`a question that waited for its seller ${answers ? 'keeps' : 'refuses a rise over'} the cache rate it was quoted`, async (t) => {
    const { request, context, ownerSigner } = await fixtureWithPrice();
    const quoteAt = async (cachedInputAtomicPerMtok: string) =>
      createControlQuote(
        request,
        {
          ...context,
          models: context.models.map((model) => ({
            ...model,
            cachedInputAtomicPerMtok,
          })),
        },
        ownerSigner,
      );
    const offered = [await quoteAt('20000'), await quoteAt(rate)];
    const router = createBuyerRouter({
      now: context.now,
      policy: parseBuyerRoutingPolicy({
        onBusy: BUYER_BUSY_POLICIES.WAIT,
        queueWaitMs: 3000,
      }),
      priceCeilings: rates,
      unresolved: async () => false,
      reference: async () => undefined,
    });
    t.after(router.close);
    const asked: unknown[] = [];
    let attempts = 0;
    const pending = router.execute(
      {
        select: async (_excluded, _signal, { priceCeilings }) => {
          asked.push(priceCeilings);
          const quote = offered.shift();
          assert.ok(quote);
          return { nodeId: quote.offer.nodeId, quote };
        },
        free: async () => assert.fail('priced quotes only'),
        paid: async ({ nodeId }) => {
          if (!attempts++) throw new UnsentSellerBusyError(nodeId);
          return 'answer';
        },
      },
      AbortSignal.timeout(5000),
    );
    if (answers) assert.equal((await pending).result, 'answer');
    else await assert.rejects(pending, { code: BUYER_ROUTING_CODES.BUSY });
    assert.deepEqual(asked, [rates, rates]);
    assert.equal(attempts, answers ? 2 : 1);
  });

void test('a removed cached price is an increase even when ordinary rates fall', () => {
  const regular = { ...rates, inputAtomicPerMtok: '80000' };
  const change = priceGuard(cached, regular);
  assert.equal(change.verdict, PRICE_GUARD_VERDICTS.RISE);
  assert.equal(withinPinnedMargin(change), false);
  assert.equal(priceGuard(rates, cached).verdict, PRICE_GUARD_VERDICTS.DROP);
});

void test('a free catalog cannot advertise cache pricing, including zero', async () => {
  const fixture = await controlFixture(true);
  Object.assign(fixture.catalog.models[0]!.pricing, {
    cachedInputAtomicPerMtok: '0',
  });
  await assert.rejects(signPublicV2(fixture.catalog, fixture.nodeSigner), {
    code: CONTROL_CODES.INVALID,
  });
});

void test('an explicitly cheaper cache ceiling binds the maximum separately from ordinary input', async () => {
  const { request, context, ownerSigner } = await fixtureWithPrice();
  request.params.priceCeilings = {
    ...cached,
    cachedInputAtomicPerMtok: '19999',
  };
  await assert.rejects(
    createControlQuote(request, context, ownerSigner),
    forbidden,
  );
});

void test('budget filtering validates cached prices and rejects malformed ceilings before scoring', () => {
  const malformed = { ...cached, cachedInputAtomicPerMtok: '100001' };
  assert.equal(listingFitsBudget(malformed, rates, '10'), false);
  assert.equal(listingFitsBudget(rates, malformed, '10'), false);
  assert.equal(listingFitsBudget(rates, cached, '10'), true);
  assert.equal(listingFitsBudget(cached, rates, '10'), true);
  assert.throws(() => priceGuard(rates, malformed), {
    code: CONTROL_CODES.INVALID,
  });
});

void test('live seller catalog keeps two prices while private signed quotes include the exact read rate and fee', async (t) => {
  const owner = await generateKeyPairSigner();
  const node = publicFixture();
  const { live } = fakeLiveOffer(0, PUBLIC_TEST_NOW);
  const { modelId } = live.selection;
  const { network, asset } = node.catalog.models[0]!.pricing;
  const now = () => PUBLIC_TEST_NOW;
  let sequence = 1;
  const { service, records } = await prepareSellerControl({
    owner,
    nodeId: node.catalog.nodeId,
    nodeSigner: node.signer,
    network,
    mint: asset,
    payTo: owner.address,
    feePayer: PUBLIC_TEST_OWNER,
    authorizer: PUBLIC_TEST_OWNER,
    endpoint: { relayUrl: null, directAddresses: [] },
    relayOnly: false,
    sequence: {
      next: async (minimum = 0) => (sequence = Math.max(sequence, minimum) + 1),
    },
    now,
    offers: {
      listed: () => [
        {
          ...live,
          offer: {
            modelId,
            kind: OFFER_PRICING_KINDS.PAID,
            reasoning: [REASONING_LEVELS.OFF],
            prices: cached,
          },
        },
      ],
      readiness: live.readiness,
    },
  });
  const { record } = records.current();
  if (record.kind !== PUBLIC_RECORD_KINDS.CATALOG) return assert.fail();
  assert.ok(
    !Object.hasOwn(record.models[0]!.pricing, 'cachedInputAtomicPerMtok'),
  );
  const wire = await controlLoopback(service, '2'.repeat(64));
  t.after(() => wire.close());
  const client = createBuyerControlClient(
    { ...wire.transport, remoteNodeId: node.catalog.nodeId },
    {
      owner: owner.address,
      nodeId: node.catalog.nodeId,
      now,
      relayAllowed: () => false,
    },
  );
  const priceCeilings = {
    inputAtomicPerMtok: '104000',
    outputAtomicPerMtok: '208000',
    cachedInputAtomicPerMtok: '20800',
  };
  const { offer } = await client.requestOffer({
    buyer: PUBLIC_TEST_OWNER,
    selection: live.selection,
    reasoning: REASONING_LEVELS.OFF,
    maxTokens: 10,
    maxAtomic: '100',
    priceCeilings,
    network,
    asset,
  });
  assert.deepEqual(offer.options, [CACHE_USAGE_OPTION]);
  assert.deepEqual(offer.prices, priceCeilings);
});
