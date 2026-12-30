import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  acceptControlQuote,
  createControlQuote,
} from '@gyblos/core/control-quotes';
import {
  CACHE_USAGE_OPTION,
  CONTROL_CODES,
  EXECUTION_PROFILES,
} from '@gyblos/protocol/constants';
import { parseOfferV2 } from '@gyblos/protocol/offer-v2';
import { catalogDigestV2, signPublicV2 } from '@gyblos/protocol/public-v2';
import {
  sellerPolicyProof,
  verifiedSellerPolicy,
} from '@gyblos/protocol/seller-policy';

import { selectionFixture } from './support/buyer-selection';

const rates = { inputAtomicPerMtok: '100000', outputAtomicPerMtok: '200000' };
const cached = { ...rates, cachedInputAtomicPerMtok: '20000' };
const profile = EXECUTION_PROFILES.BASE;

void test('an explicit base profile negotiates private cache rates independently of detached seller policy', async (t) => {
  const f = await selectionFixture(
    false,
    (context) => ({
      ...context,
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
  const listing = f.catalog.models[0]!;
  const model = { ...listing, profiles: ['future-v2', profile] };
  const catalog = { ...f.catalog, models: [model] };
  const signed = await signPublicV2(catalog, f.nodeSigner);
  f.context.catalog = signed;
  const policy = {
    maxConcurrentRequests: 3,
    offers: [{ maxConcurrentRequests: 2, acceptsGyblosCredits: true }],
  };
  const proof = await sellerPolicyProof(signed, policy, f.nodeSigner);
  assert.deepEqual(await verifiedSellerPolicy(signed, proof), policy);
  const quoted = await f.client.requestOffer({
    ...f.request.params,
    priceCeilings: cached,
  });
  assert.equal(quoted.offer.profile, profile);
  assert.deepEqual(quoted.offer.options, [CACHE_USAGE_OPTION]);
  assert.deepEqual(quoted.offer.prices, cached);
  assert.equal(quoted.offer.catalogDigest, await catalogDigestV2(catalog));
  assert.equal(Object.hasOwn(quoted.offer, 'maxConcurrentRequests'), false);
  assert.equal(Object.hasOwn(model.pricing, 'cachedInputAtomicPerMtok'), false);
  const { options: _omitted, ...withoutRead } = quoted.offer;
  assert.throws(() => parseOfferV2(withoutRead), {
    code: CONTROL_CODES.INVALID,
  });
  const request = {
    ...f.request,
    params: {
      ...f.request.params,
      profile,
      catalogDigest: quoted.offer.catalogDigest,
    },
  };
  const ordinary = await createControlQuote(request, f.context, f.ownerSigner);
  const verified = await acceptControlQuote(ordinary, request, {
    ...f.trust(),
    catalog: signed,
  });
  assert.deepEqual(verified.prices, rates);
  assert.equal(verified.profile, profile);
  await assert.rejects(
    f.client.requestOffer({
      ...f.request.params,
      priceCeilings: { ...cached, cachedInputAtomicPerMtok: '19999' },
    }),
    { code: CONTROL_CODES.POLICY },
  );
  const changed = await signPublicV2(
    {
      ...catalog,
      models: [{ ...model, profiles: [profile, 'future-v2'] }],
    },
    f.nodeSigner,
  );
  assert.equal(await verifiedSellerPolicy(changed, proof), undefined);
});
