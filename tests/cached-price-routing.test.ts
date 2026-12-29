import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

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
import { REQUEST_OPTIONS } from '@gyblos/protocol/constants';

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
