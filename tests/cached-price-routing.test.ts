import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { createBuyerControlClient, SellerRefusal } from '@gyblos/buyer/control';
import { selectVerifiedBuyerQuote } from '@gyblos/buyer/selection';
import type { LocalSellerStats } from '@gyblos/buyer/selection-stats';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import {
  BUYER_BUSY_POLICIES,
  BUYER_ROUTING_CODES,
} from '@gyblos/core/constants';
import { createControlQuote } from '@gyblos/core/control-quotes';
import type { BuyerQuoteWinner } from '@gyblos/node/buyer-quote-execution';
import {
  createBuyerRouter,
  UnsentSellerBusyError,
} from '@gyblos/node/buyer-routing';
import {
  CONTROL_CODES,
  PROMO_CODE,
  REQUEST_OPTIONS,
} from '@gyblos/protocol/constants';
import { signPromoCode } from '@gyblos/protocol/promo-code';

import { selectionFixture } from './support/buyer-selection';
import { fixtureWithPrice, forbidden, rates } from './support/cached-price';
import { strictPriceSeller } from './support/older-seller';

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

for (const [cap, questions] of [
  ['50000', 2],
  [undefined, 1],
] as const)
  void test(`an older seller still honors a coupon (cached cap: ${cap ?? 'none'})`, async (t) => {
    const { seller, params, asked } = await olderSeller(t, false, HALF);
    const now = seller.context.now();
    const promoCode = await signPromoCode(
      {
        version: PROMO_CODE.version,
        owner: seller.context.owner,
        nonce: 'cd'.repeat(PROMO_CODE.nonceBytes),
        expiresAt: now + 60_000,
        discountBps: 5000,
      },
      seller.ownerSigner,
    );
    const notices: boolean[] = [];
    const client = createBuyerControlClient(
      { ...seller.wire.transport, remoteNodeId: seller.context.nodeId },
      {
        ...seller.trust(),
        now: seller.context.now,
        promoCode,
        onPromo: (used) => notices.push(used),
      },
    );
    const { offer } = await client.requestOffer({
      ...params,
      priceCeilings: {
        ...rates,
        ...(cap !== undefined && { cachedInputAtomicPerMtok: cap }),
      },
    });
    assert.deepEqual(offer.prices, {
      inputAtomicPerMtok: '25000',
      outputAtomicPerMtok: '50000',
    });
    assert.deepEqual(
      asked.map((query) => Object.hasOwn(query as object, 'promoCode')),
      Array.from({ length: questions }, () => true),
    );
    assert.deepEqual(notices, [true]);
  });

for (const cap of ['49999', undefined])
  void test(`a refusal of terms ${cap ? 'over the cached cap leaves no' : 'without a cached cap leaves a'} cooldown`, async (t) => {
    const run = await selectionFixture(false, undefined, undefined, HALF);
    t.after(() => run.wire.close());
    run.context.models = run.context.models.map((model) => ({
      ...model,
      cacheUsage: true,
      cachedInputAtomicPerMtok: '50000',
    }));
    if (!cap)
      run.client.requestOffer = async () => {
        throw new SellerRefusal(CONTROL_CODES.POLICY);
      };
    const stats = new Map<string, LocalSellerStats>();
    const priceCeilings = {
      ...rates,
      ...(cap && { cachedInputAtomicPerMtok: cap }),
    };
    const { ok } = await selectVerifiedBuyerQuote(
      { ...run.config, request: { ...run.config.request, priceCeilings } },
      { ...run.dependencies, stats },
    );
    assert.equal(ok, false);
    const row = stats.get(run.context.nodeId);
    assert.equal(row?.cooldownUntil == null, cap !== undefined);
  });
