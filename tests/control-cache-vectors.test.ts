import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { chargeV2 } from '@gyblos/core/pricing-v2';
import {
  CACHE_USAGE_OPTION,
  CONTROL_CODES,
  PUBLIC_RECORD_KINDS,
} from '@gyblos/protocol/constants';
import {
  controlRequestDigest,
  parseOfferQuery,
} from '@gyblos/protocol/control-requests';
import { controlObject } from '@gyblos/protocol/control-validation';
import { offerDigestV2, verifyOfferV2 } from '@gyblos/protocol/offer-v2';
import {
  catalogDigestV2,
  parsePublicV2,
  verifyPublicV2,
} from '@gyblos/protocol/public-v2';

async function cacheVector() {
  const bytes = await readFile(
    new URL(
      import.meta.resolve('@gyblos/protocol/vectors/control-v2-cache.json'),
    ),
    'utf8',
  );
  const data = controlObject(JSON.parse(bytes), [
    'description',
    'catalog',
    'catalogDigest',
    'request',
    'requestDigest',
    'signedOffer',
    'offerDigest',
    'usage',
    'amountAtomic',
  ]);
  const signed = controlObject(data.catalog, ['record', 'signature']);
  const catalog = parsePublicV2(signed.record);
  assert.equal(catalog.kind, PUBLIC_RECORD_KINDS.CATALOG);
  const trust = {
    owner: catalog.owner,
    nodeId: catalog.nodeId,
    now: catalog.issuedAt,
  };
  assert.deepEqual(await verifyPublicV2(signed, trust), catalog);
  const request = parseOfferQuery(data.request);
  const envelope = controlObject(data.signedOffer, ['offer', 'signature']);
  const offer = await verifyOfferV2(envelope, trust);
  return {
    data,
    catalog,
    request,
    offer,
    signature: envelope.signature,
    trust,
  };
}

void test('the independent cache quote vector binds a private read price and ceiling to an unchanged two-rate catalog', async () => {
  const { data, catalog, request, offer } = await cacheVector();
  const model = catalog.models[0]!;
  assert.equal(Object.hasOwn(model.pricing, 'cachedInputAtomicPerMtok'), false);
  assert.equal(await catalogDigestV2(catalog), data.catalogDigest);
  assert.equal(request.params.catalogDigest, data.catalogDigest);
  assert.equal(offer.catalogDigest, data.catalogDigest);
  assert.deepEqual(request.params.options, [CACHE_USAGE_OPTION]);
  assert.deepEqual(request.params.priceCeilings, {
    inputAtomicPerMtok: '300000',
    outputAtomicPerMtok: '300000',
    cachedInputAtomicPerMtok: '30000',
  });
  assert.equal(await controlRequestDigest(request), data.requestDigest);
  assert.equal(offer.requestDigest, data.requestDigest);
  assert.equal(offer.requestId, request.requestId);
  assert.deepEqual(offer.selection, request.params.selection);
  assert.deepEqual(offer.options, request.params.options);
  assert.deepEqual(offer.prices, {
    inputAtomicPerMtok: model.pricing.inputAtomicPerMtok,
    outputAtomicPerMtok: model.pricing.outputAtomicPerMtok,
    cachedInputAtomicPerMtok: '20000',
  });
  assert.equal(await offerDigestV2(offer), data.offerDigest);
  assert.equal(String(chargeV2(data.usage, offer.prices)), data.amountAtomic);
});

void test('changing the read ceiling changes the request digest and editing the read rate invalidates the signed offer', async () => {
  const { request, offer, signature, trust } = await cacheVector();
  request.params.priceCeilings.cachedInputAtomicPerMtok = '30001';
  assert.notEqual(await controlRequestDigest(request), offer.requestDigest);
  offer.prices.cachedInputAtomicPerMtok = '20001';
  await assert.rejects(verifyOfferV2({ offer, signature }, trust), {
    code: CONTROL_CODES.SIGNATURE,
  });
});
