import assert from 'node:assert/strict';
import test from 'node:test';

import {
  guardConfirmedListing,
  listingGuardFor,
  recheckListing,
  settleConfirmedListing,
} from '@gyblos/buyer/confirmed-listing';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { ExpiredFundedQuoteError } from '@gyblos/node/batch-buyer';
import { createBuyerRouter } from '@gyblos/node/buyer-routing';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  portsFor,
  routeSetup,
  type RoutedPorts,
} from './support/requote-routed';

const seller = 'synthetic-seller';
const prices = (inputAtomicPerMtok: string, outputAtomicPerMtok: string) => ({
  inputAtomicPerMtok,
  outputAtomicPerMtok,
});
const baseline = {
  nodeId: seller,
  owner: 'synthetic-owner',
  modelId: 'synthetic-model',
  ...prices('100000', '200000'),
};
function winner(input: string, output: string, nodeId = seller) {
  return {
    nodeId,
    quote: {
      offer: {
        owner: baseline.owner,
        selection: {
          modelId: baseline.modelId,
          variant: null,
          quantization: null,
        },
        model: { contextTokens: 8192 },
        prices: prices(input, output),
      },
    },
  };
}

void test('opted-in fixed prices cap both rates at exactly five percent without moving the reference', async () => {
  const guard = listingGuardFor(
    {
      readListings: async () => [baseline],
      allowPinnedMargin: true,
      recordListing: async () => assert.fail('the margin must never compound'),
    },
    seller,
    '1',
    undefined,
  );
  assert.ok(guard);
  const atLimit = winner('105000', '210000');
  await guardConfirmedListing(guard, atLimit);
  await recheckListing(guard, atLimit);
  await settleConfirmedListing(guard, atLimit);
  for (const quote of [
    winner('105001', '1'),
    winner('1', '210001'),
    winner('108000', '200000'),
  ])
    await assert.rejects(guardConfirmedListing(guard, quote), {
      code: SESSION_CODES.PRICE_CHANGED,
    });
});

void test('margin never permits a zero rate to become paid, and defaults to strict if omitted', async () => {
  const strict = listingGuardFor(
    { readListings: async () => [baseline] },
    seller,
    '1',
    undefined,
  );
  const zero = listingGuardFor(
    {
      readListings: async () => [{ ...baseline, inputAtomicPerMtok: '0' }],
      allowPinnedMargin: true,
    },
    seller,
    '1',
    undefined,
  );
  assert.ok(strict);
  assert.ok(zero);
  for (const guard of [strict, zero])
    await assert.rejects(
      guardConfirmedListing(guard, winner('100001', '200000')),
      { code: SESSION_CODES.PRICE_CHANGED },
    );
});

void test('Auto with explicit ceilings accepts a rise within limits and rejects either excess before sending', async () => {
  const guard = listingGuardFor(
    {
      readListings: async () => [baseline],
      autoPriceCeilings: true,
      recordListing: async () =>
        assert.fail('Auto cannot change a fixed approval'),
    },
    undefined,
    '1',
    undefined,
    prices('110000', '220000'),
  );
  assert.ok(guard);
  const atLimit = winner('110000', '220000');
  await guardConfirmedListing(guard, atLimit);
  await recheckListing(guard, atLimit);
  await settleConfirmedListing(guard, atLimit);
  for (const quote of [winner('110001', '1'), winner('1', '220001')]) {
    await assert.rejects(guardConfirmedListing(guard, quote), {
      code: SESSION_CODES.PRICE_CHANGED,
    });
    await assert.rejects(recheckListing(guard, quote), {
      code: SESSION_CODES.PRICE_CHANGED,
    });
  }
});

const idle = async () => ({ blocker: null, channelRemainingAtomic: null });
function manager(
  execute: RoutedPorts['manager']['execute'],
): RoutedPorts['manager'] {
  return {
    execute,
    unresolved: async () => false,
    checkChannel: async () => {},
    preflight: async () => {},
    retired: idle,
    pinned: idle,
  };
}

void test('Auto skips a seller above either authorized rate before dispatch', async (t) => {
  const setup = await routeSetup(t, {
    nodeId: 'b'.repeat(64),
    prices: prices('900000', '900000'),
  });
  const { first, second } = setup;
  const guard = listingGuardFor(
    {
      readListings: async () => [],
      autoPriceCeilings: true,
    },
    undefined,
    '1',
    undefined,
    prices('900000', '1000000'),
  );
  assert.ok(guard);
  const ports = portsFor(
    setup,
    manager(async () => assert.fail('no sends during selection')),
    { selection: setup.request.selection, maxTokens: 10 },
    { selections: new Map(), sending: new Map() },
    [],
    {
      listingGuard: guard,
      sellers: [
        { nodeId: first.offer.nodeId, quote: first },
        { nodeId: second.offer.nodeId, quote: second },
      ],
    },
  );
  const result = await ports.select(new Set(), new AbortController().signal, {
    priceCeilings: setup.request.priceCeilings,
  });
  assert.equal(result.nodeId, second.offer.nodeId);
});

void test('a funded requote within a fixed seller margin keeps the original maximum and may proceed', async (t) => {
  const setup = await routeSetup(t, { prices: prices('1050000', '1000000') });
  const { first, nodeId } = setup;
  setup.request.priceCeilings = prices('1050000', '1000000');
  const guard = listingGuardFor(
    {
      readListings: async () => [
        {
          nodeId,
          modelId: first.offer.selection.modelId,
          owner: first.offer.owner,
          ...first.offer.prices,
        },
      ],
      allowPinnedMargin: true,
    },
    nodeId,
    '1',
    undefined,
  );
  assert.ok(guard);
  const initial = await guardConfirmedListing(guard, { nodeId, quote: first });
  const sent: string[] = [];
  const ports = portsFor(
    setup,
    manager(async (quote) => {
      sent.push(quote.offer.requestId);
      if (quote === first)
        throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
      throw new Error('reached the authorized quote');
    }),
    { selection: setup.request.selection, maxTokens: 10 },
    { selections: new Map(), sending: new Map() },
    [],
    { listingGuard: guard },
  );
  assert.equal(setup.second.offer.maxAtomic, first.offer.maxAtomic);
  await assert.rejects(
    ports.paid(initial, new AbortController().signal),
    /reached the authorized quote/,
  );
  assert.deepEqual(sent, [first.offer.requestId, setup.second.offer.requestId]);
});

void test('a funded Auto requote honors tighter route ceilings even if the selector ignores them', async (t) => {
  const setup = await routeSetup(t, { prices: prices('1050000', '1000000') });
  const { first, second, nodeId } = setup;
  const limits = prices('1100000', '1100000');
  setup.request.priceCeilings = limits;
  const guard = listingGuardFor(
    { readListings: async () => [], autoPriceCeilings: true },
    undefined,
    '1',
    undefined,
    limits,
  );
  assert.ok(guard);
  const sellers = [
    { nodeId, quote: first },
    { nodeId, quote: second },
  ];
  const sent: string[] = [];
  const ports = portsFor(
    setup,
    manager(async (quote) => {
      sent.push(quote.offer.requestId);
      sellers.shift();
      throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
    }),
    { selection: setup.request.selection, maxTokens: 10 },
    { selections: new Map(), sending: new Map() },
    [],
    { listingGuard: guard, sellers },
  );
  const router = createBuyerRouter({
    policy: parseBuyerRoutingPolicy({}),
    priceCeilings: limits,
    unresolved: async () => false,
    reference: async () => undefined,
  });
  t.after(() => router.close());
  assert.equal(second.offer.maxAtomic, first.offer.maxAtomic);
  await assert.rejects(
    router.execute(ports, new AbortController().signal, {
      key: first.offer.selection.modelId,
      priceCeilings: first.offer.prices,
    }),
    { code: SESSION_CODES.PRICE_CHANGED },
  );
  assert.deepEqual(sent, [first.offer.requestId]);
});

void test('a funded routed renewal after a promo expires cannot lose a hard read ceiling omitted from the first quote', async (t) => {
  const listedPrices = prices('2000000', '2000000');
  const setup = await routeSetup(t, { prices: listedPrices });
  const { first, nodeId } = setup;
  const limited = { ...listedPrices, cachedInputAtomicPerMtok: '1000000' };
  setup.request.priceCeilings = limited;
  const sent: string[] = [];
  const ports = portsFor(
    setup,
    manager(async (quote) => {
      sent.push(quote.offer.requestId);
      if (quote === first)
        throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
      throw new Error('the replacement must not run');
    }),
    { selection: setup.request.selection, maxTokens: 10 },
    { selections: new Map(), sending: new Map() },
    [],
    { sellerPolicy: false },
  );
  await assert.rejects(
    ports.paid(
      { nodeId, quote: first, listedPrices },
      new AbortController().signal,
    ),
    { code: SESSION_CODES.PRICE_CHANGED },
  );
  assert.deepEqual(sent, [first.offer.requestId]);
});

void test('a manually chosen seller can renew the same output price above Auto while a strict read cap still applies', async (t) => {
  const setup = await routeSetup(t);
  const { first, second, nodeId } = setup;
  const limits = {
    ...prices('1000000', '100000'),
    cachedInputAtomicPerMtok: '1000000',
  };
  setup.request.priceCeilings = limits;
  const sellerChoice = {
    ...first.offer.selection,
    owner: first.offer.owner,
    nodeId,
    contextTokens: first.offer.model.contextTokens,
    ...first.offer.prices,
    expiresAt: first.offer.expiresAt,
  };
  const sent: string[] = [];
  const ports = portsFor(
    setup,
    manager(async (quote) => {
      sent.push(quote.offer.requestId);
      if (quote === first)
        throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
      throw new Error('accepted unchanged manual choice');
    }),
    { selection: setup.request.selection, maxTokens: 10, sellerChoice },
    { selections: new Map(), sending: new Map() },
    [],
    { sellerPolicy: false },
  );
  await assert.rejects(
    ports.paid({ nodeId, quote: first }, new AbortController().signal),
    /accepted unchanged manual choice/,
  );
  assert.deepEqual(sent, [first.offer.requestId, second.offer.requestId]);
});
