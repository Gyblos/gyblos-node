import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  acceptControlQuote,
  createControlQuote,
} from '@gyblos/core/control-quotes';
import {
  CACHE_USAGE_OPTION,
  CONTROL_CODES,
  CONTROL_METERING_MODES,
  REQUEST_OPTION_LIMITS,
} from '@gyblos/protocol/constants';
import {
  buildOfferQuery,
  controlRequestDigest,
  parseOfferQuery,
} from '@gyblos/protocol/control-requests';
import {
  offerDigestV2,
  parseOfferV2,
  signOfferV2,
} from '@gyblos/protocol/offer-v2';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';
import cacheQuote from '@gyblos/protocol/vectors/control-v2-cache.json' with { type: 'json' };
import profile from '@gyblos/protocol/vectors/session-window-v7.json' with { type: 'json' };

import {
  cached,
  fixtureWithPrice,
  forbidden,
  rates,
} from './support/cached-price';
import { controlFixture } from './support/control-fixture';

const { windowOption } = SESSION_BLOCKS;
const both = [CACHE_USAGE_OPTION, windowOption];
const invalid = { code: CONTROL_CODES.INVALID };

void test('T01 the window negotiation vector pins the v7 protocol and the signed request and offer fields', async () => {
  assert.equal(SESSION_BLOCKS.windowAlpn, profile.alpn);
  assert.equal(SESSION_BLOCKS.version, profile.blockVersion);
  const { requestId, params } = parseOfferQuery(cacheQuote.request);
  const request = buildOfferQuery(requestId, params, undefined, true);
  assert.deepEqual(request.params.options, profile.options);
  const requestDigest = await controlRequestDigest(request);
  assert.equal(requestDigest, profile.requestDigest);
  const offer = parseOfferV2({
    ...cacheQuote.signedOffer.offer,
    requestDigest,
    options: request.params.options,
    blockWindow: profile.blockWindow,
  });
  assert.equal(await offerDigestV2(offer), profile.offerDigest);
  assert.notEqual(
    await offerDigestV2({ ...offer, blockWindow: profile.blockWindow + 1 }),
    profile.offerDigest,
  );
});

void test('a paid buyer requests a session window and cache independently, only when there is room', async () => {
  const {
    request: { requestId, params },
  } = await controlFixture();
  const ask = (value: typeof params, enabled = true) =>
    buildOfferQuery(requestId, value, undefined, enabled).params.options;
  assert.deepEqual(ask(params), both);
  assert.deepEqual(ask({ ...params, options: both }), both);
  assert.deepEqual(ask({ ...params, tools: true }), [CACHE_USAGE_OPTION]);
  assert.deepEqual(ask({ ...params, maxAtomic: '0' }), [CACHE_USAGE_OPTION]);
  assert.equal(ask(params, false), undefined);
  const options = Array.from(
    { length: REQUEST_OPTION_LIMITS.names - 1 },
    (_, i) => 'opt' + i,
  );
  assert.deepEqual(ask({ ...params, options }), [
    ...options,
    CACHE_USAGE_OPTION,
  ]);
  assert.throws(() => ask({ ...params, options: [] }), invalid);
});

void test('the signed window and cache rate bind together, while earlier buyers retain their exact quote format', async () => {
  const { request, context, ownerSigner, trust } = await fixtureWithPrice();
  context.blockWindow = 8;
  const quote = async () =>
    acceptControlQuote(
      await createControlQuote(request, context, ownerSigner),
      request,
      trust(),
    );
  const legacy = await quote();
  assert.deepEqual(legacy.options, [CACHE_USAGE_OPTION]);
  assert.equal(Object.hasOwn(legacy, 'blockWindow'), false);
  assert.deepEqual(legacy.prices, cached);
  request.params.options = both;
  const offer = await quote();
  assert.deepEqual(offer.options, both);
  assert.equal(offer.blockWindow, 8);
  assert.deepEqual(offer.prices, cached);
  assert.throws(() => parseOfferV2({ ...legacy, blockWindow: 8 }), invalid);
  assert.throws(() => parseOfferV2({ ...legacy, options: both }), invalid);
  for (const blockWindow of [1, 1.5, SESSION_BLOCKS.maxWindow + 1])
    assert.throws(() => parseOfferV2({ ...offer, blockWindow }), invalid);
  request.params.options = [windowOption];
  const windowOnly = await quote();
  assert.equal(windowOnly.blockWindow, 8);
  assert.deepEqual(windowOnly.prices, rates);
});

void test('free, declared, tool and unconfigured offers decline windows without losing negotiated cache measurement', async () => {
  for (const mode of ['free', 'declared', 'tools', 'unconfigured']) {
    const { request, context, ownerSigner, trust } = await controlFixture(
      mode === 'free',
    );
    request.params.options = both;
    if (mode === 'tools') request.params.tools = true;
    if (mode !== 'unconfigured') context.blockWindow = 8;
    context.models = context.models.map((model) => ({
      ...model,
      tools: true,
      cacheUsage: true,
      ...(mode === 'declared' && {
        meteringMode: CONTROL_METERING_MODES.DECLARED,
      }),
    }));
    const signed = await createControlQuote(request, context, ownerSigner);
    const offer = await acceptControlQuote(signed, request, trust());
    assert.deepEqual(offer.options, [CACHE_USAGE_OPTION]);
    assert.equal(Object.hasOwn(offer, 'blockWindow'), false);
    const unexpected = { ...offer, options: both, blockWindow: 8 };
    if (mode === 'declared' || mode === 'free') {
      assert.throws(() => parseOfferV2(unexpected), invalid);
    } else if (mode === 'tools') {
      const forged = await signOfferV2(unexpected, ownerSigner);
      await assert.rejects(
        acceptControlQuote(forged, request, trust()),
        forbidden,
      );
    }
  }
});

void test('minimum prices bind all negotiated seller rates without introducing a public cache price', async () => {
  const { request, context, ownerSigner } = await fixtureWithPrice();
  for (const minimumPrices of [
    { ...cached, cachedInputAtomicPerMtok: '20001' },
    { ...cached, inputAtomicPerMtok: '100001' },
    { ...cached, outputAtomicPerMtok: '200001' },
  ]) {
    context.models = context.models.map((model) => ({
      ...model,
      minimumPrices,
    }));
    await assert.rejects(
      createControlQuote(request, context, ownerSigner),
      forbidden,
    );
  }
  context.models = context.models.map((model) => ({
    ...model,
    minimumPrices: cached,
  }));
  const signed = await createControlQuote(request, context, ownerSigner);
  assert.deepEqual(signed.offer.prices, cached);
});
