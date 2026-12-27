import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  guardConfirmedListing,
  listingGuardFor,
  settleConfirmedListing,
} from '@gyblos/buyer/confirmed-listing';
import { LISTING_RECORD } from '@gyblos/buyer/listing-record';
import { paidRequote } from '@gyblos/buyer/paid-attempt';
import type { ConfirmedListing } from '@gyblos/buyer/selection-config';
import * as retiring from '@gyblos/buyer/session-retirement';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { limitPrices } from '@gyblos/node/buyer-quote-execution';
import {
  createBuyerRouter,
  type BuyerRoutePorts,
} from '@gyblos/node/buyer-routing';
import { OVERBILLED_KINDS } from '@gyblos/node/constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchDeferred } from './support/batch-deferred';
import { batchQuote } from './support/batch-quote';
import { multisellerSession } from './support/multiseller-session';
import { noUnresolved } from './support/requote-fixtures';
import { none, POOL } from './support/session-retirement';

const LISTED = {
  inputAtomicPerMtok: '8000000',
  outputAtomicPerMtok: '8000000',
};
const DISCOUNTED = {
  inputAtomicPerMtok: '4000000',
  outputAtomicPerMtok: '4000000',
};
const FREE = { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' };
const LIMITS = {
  inputAtomicPerMtok: '9000000',
  outputAtomicPerMtok: '9000000',
};

void test('while a discounted seller is busy, another seller may cost up to the listed price', async (t) => {
  const source = await multisellerSession();
  t.after(source.close);
  const [first, second] = await Promise.all(
    source.offers.map((offer, index) => offer.quote(index + 1)),
  );
  assert.ok(first && second);
  const router = createBuyerRouter({
    now: source.a.now,
    policy: parseBuyerRoutingPolicy(undefined),
    priceCeilings: LIMITS,
    unresolved: async () => false,
    reference: async () => assert.fail('the quote gives the price'),
  });
  t.after(router.close);
  const entered = batchDeferred<void>();
  const finish = batchDeferred<void>();
  const limits: TokenPricesV2[] = [];
  const ports: BuyerRoutePorts<string> = {
    select: async (excluded, _signal, policy) => {
      if (!excluded.has(first.offer.nodeId))
        return {
          nodeId: first.offer.nodeId,
          quote: {
            ...first,
            offer: { ...first.offer, prices: DISCOUNTED },
          },
          listedPrices: LISTED,
        };
      limits.push(policy.priceCeilings);
      return { nodeId: second.offer.nodeId, quote: second };
    },
    free: async () => assert.fail('priced quotes only'),
    paid: async (winner) => {
      if (winner.nodeId === first.offer.nodeId) {
        entered.resolve();
        await finish.promise;
      }
      return winner.nodeId;
    },
  };
  const busy = router.execute(ports, AbortSignal.timeout(3000));
  await entered.promise;
  try {
    const other = await router.execute(ports, AbortSignal.timeout(3000));
    assert.equal(other.result, second.offer.nodeId);
    assert.deepEqual(limits, [LISTED]);
  } finally {
    finish.resolve();
    await busy;
  }
});

void test('a second quote of the same seller may cost the listed price, and not more', async () => {
  const { quote } = await batchQuote();
  const at = (input: string, output: string) => ({
    nodeId: quote.offer.nodeId,
    quote: {
      ...quote,
      offer: {
        ...quote.offer,
        prices: { inputAtomicPerMtok: input, outputAtomicPerMtok: output },
      },
    },
    listedPrices: LISTED,
  });
  const again = (output: string) =>
    paidRequote(
      async () => at(LISTED.inputAtomicPerMtok, output),
      new AbortController().signal,
      false,
      noUnresolved,
    )(at(DISCOUNTED.inputAtomicPerMtok, DISCOUNTED.outputAtomicPerMtok));
  const listed = await again(LISTED.outputAtomicPerMtok);
  assert.deepEqual(listed.quote.offer.prices, LISTED);
  await assert.rejects(again('8000001'), { code: SESSION_CODES.PRICE_CHANGED });
});

for (const reason of ['closed its channel', 'was stopped'] as const)
  void test(`the seller that replaces a discounted one that ${reason} may cost up to the listed price`, async () => {
    const state: retiring.RetirementState = {};
    const { quote } = await batchQuote();
    const limits: TokenPricesV2[] = [];
    const ports: BuyerRoutePorts<string> = {
      free: async (winner) => winner.nodeId,
      select: async (excluded, _signal, policy) => {
        if (!excluded.has('A'))
          return { nodeId: 'A', quote, listedPrices: LISTED };
        limits.push(policy.priceCeilings);
        return { nodeId: 'B', quote };
      },
      paid: async (winner) => {
        if (winner.nodeId === 'A') throw new retiring.RetiredSellerChannel('A');
        return winner.nodeId;
      },
    };
    const routed = retiring
      .refusals(state, POOL, async () => [], none)
      .route(ports);
    if (reason === 'was stopped')
      retiring
        .overbilledPort(state)
        .onOverbilled('A', OVERBILLED_KINDS.IMPOSSIBLE);
    const signal = new AbortController().signal;
    const winner = await routed.select(new Set(), signal, {
      priceCeilings: LIMITS,
    });
    if (reason === 'closed its channel') await routed.paid(winner, signal);
    assert.deepEqual(limits, [LISTED]);
  });

void test('a free quote on a priced listing never raises the next limit above free', async () => {
  const { quote } = await batchQuote();
  const winner = (prices: TokenPricesV2) => ({
    quote: { ...quote, offer: { ...quote.offer, prices } },
    listedPrices: LISTED,
  });
  assert.deepEqual(limitPrices(winner(FREE)), FREE);
  assert.deepEqual(limitPrices(winner(DISCOUNTED)), LISTED);
});

for (const [acceptPriceChange, recordedPrices] of [
  [false, LISTED],
  [true, DISCOUNTED],
] as const)
  void test(`a seller the index does not list is recorded at its ${acceptPriceChange ? 'accepted quote' : 'listed price'} when a code lowered the quote`, async () => {
    const recorded: ConfirmedListing[] = [];
    const guard = listingGuardFor(
      {
        readListings: async () => [],
        recordListing: async (listing) => {
          recorded.push(listing);
          return LISTING_RECORD.ADDED;
        },
        acceptPriceChange,
      },
      undefined,
      '1000000000',
      undefined,
    );
    assert.ok(guard);
    const winner = {
      nodeId: 'node-a',
      listed: [],
      listedPrices: LISTED,
      quote: {
        offer: {
          owner: 'owner-a',
          selection: { modelId: 'model-a', variant: null, quantization: null },
          model: { contextTokens: 8192 },
          prices: DISCOUNTED,
        },
      },
    };
    await guardConfirmedListing(guard, winner);
    await settleConfirmedListing(guard, winner);
    assert.deepEqual(recorded, [
      {
        owner: 'owner-a',
        nodeId: 'node-a',
        modelId: 'model-a',
        ...recordedPrices,
      },
    ]);
  });

void test('a question a discounted seller could not take may cost the listed price at the next one', async (t) => {
  const source = await multisellerSession();
  t.after(source.close);
  const [first, second] = await Promise.all(
    source.offers.map((offer, index) => offer.quote(index + 1)),
  );
  assert.ok(first && second);
  const router = createBuyerRouter({
    now: source.a.now,
    policy: parseBuyerRoutingPolicy(undefined),
    priceCeilings: LIMITS,
    unresolved: async () => false,
    reference: async () => assert.fail('the quote gives the price'),
  });
  t.after(router.close);
  const limits: TokenPricesV2[] = [];
  const answered = await router.execute<string>(
    {
      select: async (excluded, _signal, policy) => {
        limits.push(policy.priceCeilings);
        if (excluded.has(first.offer.nodeId))
          return { nodeId: second.offer.nodeId, quote: second };
        return {
          nodeId: first.offer.nodeId,
          quote: { ...first, offer: { ...first.offer, prices: DISCOUNTED } },
          listedPrices: LISTED,
        };
      },
      free: async () => assert.fail('priced quotes only'),
      paid: async ({ nodeId }) =>
        nodeId === first.offer.nodeId ? undefined : nodeId,
    },
    AbortSignal.timeout(3000),
  );
  assert.equal(answered.result, second.offer.nodeId);
  assert.deepEqual(limits, [LIMITS, LISTED]);
});
