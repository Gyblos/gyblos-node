import assert from 'node:assert/strict';
import test from 'node:test';

import {
  fallbackPriceCeilings,
  parseBuyerRoutingPolicy,
} from '@gyblos/core/buyer-routing';
import { PRICE_GUARD_VERDICTS } from '@gyblos/core/constants';
import {
  acceptControlQuote,
  createControlQuote,
} from '@gyblos/core/control-quotes';
import { priceGuard, withinPinnedMargin } from '@gyblos/core/price-guard';
import { listingFitsBudget } from '@gyblos/core/seller-selection';
import {
  CACHE_USAGE_OPTION,
  CONTROL_CODES,
  PROMO_CODE,
} from '@gyblos/protocol/constants';
import { parseOfferQuery } from '@gyblos/protocol/control-requests';
import { parseOfferV2, signOfferV2 } from '@gyblos/protocol/offer-v2';
import { signPromoCode } from '@gyblos/protocol/promo-code';
import { signPublicV2 } from '@gyblos/protocol/public-v2';

import { selectionFixture } from './support/buyer-selection';
import { controlFixture } from './support/control-fixture';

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

void test('fallback ceilings preserve the cheapest cache rate', () => {
  assert.deepEqual(
    fallbackPriceCeilings(parseBuyerRoutingPolicy(), cached, rates),
    cached,
  );
  assert.deepEqual(
    fallbackPriceCeilings(parseBuyerRoutingPolicy(), rates, cached),
    cached,
  );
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
  fixture.catalog.models[0]!.pricing.cachedInputAtomicPerMtok = '0';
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
