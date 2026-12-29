import assert from 'node:assert/strict';
import test from 'node:test';

import { createBuyerControlClient } from '@gyblos/buyer/control';
import {
  acceptControlQuote,
  createControlQuote,
} from '@gyblos/core/control-quotes';
import { PromoRedemptionLedger } from '@gyblos/core/promo-codes';
import { CONTROL_CODES, PROMO_CODE } from '@gyblos/protocol/constants';
import { parseOfferQuery } from '@gyblos/protocol/control-requests';
import type { OfferQuery } from '@gyblos/protocol/control-types';
import { signPromoCode } from '@gyblos/protocol/promo-code';
import { catalogDigestV2, signPublicV2 } from '@gyblos/protocol/public-v2';

import { controlFixture } from './support/control-fixture';

const NOW = 1_800_000_000_000;

async function codeFor(
  fixture: Awaited<ReturnType<typeof controlFixture>>,
  discountBps: number,
  expiresAt = NOW + 60_000,
) {
  return signPromoCode(
    {
      version: PROMO_CODE.version,
      owner: fixture.context.owner,
      nonce: 'cd'.repeat(PROMO_CODE.nonceBytes),
      expiresAt,
      discountBps,
    },
    fixture.ownerSigner,
  );
}

function withCode(
  fixture: Awaited<ReturnType<typeof controlFixture>>,
  promoCode: string,
): OfferQuery {
  return {
    ...fixture.request,
    params: { ...fixture.request.params, promoCode },
  };
}

void test('a promo-required free offer refuses code-less and invalid-code quotes', async () => {
  const fixture = await controlFixture(true);
  fixture.context.models[0]!.promoRequired = true;
  fixture.context.promoLedger = new PromoRedemptionLedger();
  fixture.setNow(NOW);
  await assert.rejects(
    createControlQuote(fixture.request, fixture.context, fixture.ownerSigner),
    { code: CONTROL_CODES.POLICY },
  );
  const other = await controlFixture(true);
  const foreign = await codeFor(other, 10000);
  await assert.rejects(
    createControlQuote(
      withCode(fixture, foreign),
      fixture.context,
      fixture.ownerSigner,
    ),
    { code: CONTROL_CODES.POLICY },
  );
  const expired = await codeFor(fixture, 10000, NOW);
  await assert.rejects(
    createControlQuote(
      withCode(fixture, expired),
      fixture.context,
      fixture.ownerSigner,
    ),
    { code: CONTROL_CODES.POLICY },
  );
});

void test('a valid 100% code turns a promo-required free offer into a signed free quote', async () => {
  const fixture = await controlFixture(true);
  fixture.context.models[0]!.promoRequired = true;
  fixture.context.promoLedger = new PromoRedemptionLedger();
  fixture.setNow(NOW);
  const request = withCode(fixture, await codeFor(fixture, 10000));
  const signed = await createControlQuote(
    request,
    fixture.context,
    fixture.ownerSigner,
  );
  assert.equal(signed.offer.prices.inputAtomicPerMtok, '0');
  assert.equal(signed.offer.prices.outputAtomicPerMtok, '0');
  assert.equal(signed.offer.maxAtomic, '0');
  await acceptControlQuote(signed, request, fixture.trust());
});

void test('a partial discount rewrites the signed prices and the buyer expects exactly them', async () => {
  const fixture = await controlFixture();
  fixture.catalog.models[0]!.pricing.inputAtomicPerMtok = '1000000';
  fixture.catalog.models[0]!.pricing.outputAtomicPerMtok = '2000000';
  fixture.context.catalog = await signPublicV2(
    fixture.catalog,
    fixture.nodeSigner,
  );
  fixture.request.params.catalogDigest = await catalogDigestV2(fixture.catalog);
  fixture.request.params.priceCeilings = {
    inputAtomicPerMtok: '2000000',
    outputAtomicPerMtok: '4000000',
  };
  fixture.setNow(NOW);
  const code = await codeFor(fixture, 5000);
  const request = withCode(fixture, code);
  const signed = await createControlQuote(
    request,
    fixture.context,
    fixture.ownerSigner,
  );
  assert.equal(signed.offer.prices.inputAtomicPerMtok, '500000');
  assert.equal(signed.offer.prices.outputAtomicPerMtok, '1000000');
  assert.equal(signed.offer.maxAtomic, fixture.request.params.maxAtomic);
  await acceptControlQuote(signed, request, fixture.trust());
  const plain = await createControlQuote(
    fixture.request,
    fixture.context,
    fixture.ownerSigner,
  );
  assert.equal(plain.offer.prices.inputAtomicPerMtok, '1000000');
  await acceptControlQuote(plain, fixture.request, fixture.trust());
  await assert.rejects(
    acceptControlQuote(signed, fixture.request, fixture.trust()),
    { code: CONTROL_CODES.POLICY },
  );
  const other = withCode(fixture, await codeFor(fixture, 2500));
  await assert.rejects(acceptControlQuote(signed, other, fixture.trust()), {
    code: CONTROL_CODES.POLICY,
  });
});

void test('a 100% code is refused on a paid offer: only free listings have a free router', async () => {
  const fixture = await controlFixture();
  fixture.setNow(NOW);
  const request = withCode(fixture, await codeFor(fixture, 10000));
  await assert.rejects(
    createControlQuote(request, fixture.context, fixture.ownerSigner),
    { code: CONTROL_CODES.POLICY },
  );
});

void test('the redemption ledger binds one buyer node id per code', async () => {
  const fixture = await controlFixture(true);
  fixture.context.models[0]!.promoRequired = true;
  fixture.context.promoLedger = new PromoRedemptionLedger();
  fixture.setNow(NOW);
  const code = await codeFor(fixture, 10000);
  const first = withCode(fixture, code);
  await createControlQuote(first, fixture.context, fixture.ownerSigner);
  await createControlQuote(first, fixture.context, fixture.ownerSigner);
  const stranger: OfferQuery = {
    ...first,
    params: { ...first.params, buyerNodeId: '3'.repeat(64) },
  };
  await assert.rejects(
    createControlQuote(stranger, fixture.context, fixture.ownerSigner),
    { code: CONTROL_CODES.POLICY },
  );
});

void test('a malformed promo payload is a policy refusal, not an internal error', async () => {
  const fixture = await controlFixture(true);
  fixture.context.models[0]!.promoRequired = true;
  fixture.context.promoLedger = new PromoRedemptionLedger();
  fixture.setNow(NOW);
  const notJson = Buffer.from('{not json').toString('base64');
  const sig = Buffer.alloc(64, 1).toString('base64');
  const request = withCode(fixture, `${PROMO_CODE.prefix}.${notJson}.${sig}`);
  await assert.rejects(
    createControlQuote(request, fixture.context, fixture.ownerSigner),
    { code: CONTROL_CODES.POLICY },
  );
});

void test('a code is redeemed only after the quote passes policy, not before', async () => {
  const fixture = await controlFixture();
  fixture.setNow(NOW);
  const ledger = new PromoRedemptionLedger();
  fixture.context.promoLedger = ledger;
  const code = await codeFor(fixture, 5000);
  const tooTight: OfferQuery = {
    ...withCode(fixture, code),
    params: {
      ...fixture.request.params,
      promoCode: code,
      priceCeilings: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
    },
  };
  await assert.rejects(
    createControlQuote(tooTight, fixture.context, fixture.ownerSigner),
    { code: CONTROL_CODES.POLICY },
  );
  assert.equal(ledger.bound('cd'.repeat(PROMO_CODE.nonceBytes)), undefined);
});

type Seller = Awaited<ReturnType<typeof controlFixture>>;

function promoClient(
  seller: Seller,
  promoCode: string | undefined,
  refusal?: string,
) {
  const requests: OfferQuery[] = [];
  const notices: boolean[] = [];
  const client = createBuyerControlClient(
    {
      remoteNodeId: seller.context.nodeId,
      localNodeId: seller.request.params.buyerNodeId,
      close: async () => {},
      exchange: async (value) => {
        const query = parseOfferQuery(value);
        requests.push(query);
        const header = { version: query.version, requestId: query.requestId };
        if (refusal !== undefined && query.params.promoCode)
          return { ...header, error: { code: refusal } };
        return {
          ...header,
          result: {
            method: query.method,
            offer: await createControlQuote(
              query,
              seller.context,
              seller.ownerSigner,
            ),
          },
        };
      },
    },
    {
      ...seller.trust(),
      now: seller.context.now,
      promoCode,
      onPromo: (accepted) => notices.push(accepted),
    },
  );
  return { client, requests, notices };
}

void test('the buyer sends a stored code only when it verifies for the seller at the current time', async () => {
  const owner = await controlFixture();
  const other = await controlFixture();
  const valid = await codeFor(owner, 5000);
  const expired = await codeFor(owner, 5000, NOW);
  const parts = valid.split('.');
  const flipped = parts[2]!.startsWith('A') ? 'B' : 'A';
  const forged = [parts[0], parts[1], flipped + parts[2]!.slice(1)].join('.');
  for (const [seller, code, sent] of [
    [owner, valid, valid],
    [owner, expired, undefined],
    [owner, forged, undefined],
    [other, valid, undefined],
  ] as const) {
    seller.setNow(NOW);
    const { client, requests } = promoClient(seller, code);
    await client.useCatalog(seller.context.catalog);
    const signed = await client.requestOffer(seller.request.params);
    assert.deepEqual(
      requests.map((query) => query.params.promoCode),
      [sent],
    );
    assert.equal(
      signed.offer.prices.outputAtomicPerMtok,
      sent === undefined ? '2' : '1',
    );
  }
});

void test('a seller refusal of the code retries once without it within the same ceilings', async () => {
  const seller = await controlFixture();
  const code = await codeFor(seller, 5000);
  for (const refusal of [CONTROL_CODES.POLICY, CONTROL_CODES.INVALID]) {
    seller.setNow(NOW);
    const { client, requests } = promoClient(seller, code, refusal);
    await client.useCatalog(seller.context.catalog);
    const signed = await client.requestOffer(seller.request.params);
    assert.deepEqual(
      requests.map((query) => query.params.promoCode),
      [code, undefined],
    );
    assert.deepEqual(signed.offer.prices, {
      inputAtomicPerMtok: '1',
      outputAtomicPerMtok: '2',
    });
    assert.equal(
      new Set(requests.map((query) => query.requestId)).size,
      requests.length,
    );
    for (const query of requests)
      assert.deepEqual(
        query.params.priceCeilings,
        seller.request.params.priceCeilings,
      );
  }
  seller.setNow(NOW);
  const busy = promoClient(seller, code, CONTROL_CODES.BUSY);
  await busy.client.useCatalog(seller.context.catalog);
  await assert.rejects(busy.client.requestOffer(seller.request.params), {
    code: CONTROL_CODES.BUSY,
  });
  assert.equal(busy.requests.length, 1);
});

void test('a promo code passed in the quote terms is never sent', async () => {
  const seller = await controlFixture();
  const stored = await codeFor(seller, 5000);
  const expired = await codeFor(seller, 5000, NOW);
  for (const [saved, refusal, sent] of [
    [undefined, undefined, [undefined]],
    [stored, CONTROL_CODES.POLICY, [stored, undefined]],
  ] as const) {
    seller.setNow(NOW);
    const { client, requests } = promoClient(seller, saved, refusal);
    await client.useCatalog(seller.context.catalog);
    await client.requestOffer({
      ...seller.request.params,
      promoCode: expired,
    });
    assert.deepEqual(
      requests.map((query) => query.params.promoCode),
      sent,
    );
  }
});

void test('a declined promo keeps an explicit cache ceiling and is dropped only after the retry without that field', async () => {
  const seller = await controlFixture();
  const code = await codeFor(seller, 5000);
  const priceCeilings = {
    ...seller.request.params.priceCeilings,
    cachedInputAtomicPerMtok: '2',
  };
  const { outputAtomicPerMtok } = priceCeilings;
  const ordinary = { inputAtomicPerMtok: '2', outputAtomicPerMtok };
  for (const [refusal, sent] of [
    [
      CONTROL_CODES.POLICY,
      [
        [code, priceCeilings],
        [undefined, priceCeilings],
      ],
    ],
    [
      CONTROL_CODES.INVALID,
      [
        [code, priceCeilings],
        [code, ordinary],
        [undefined, ordinary],
      ],
    ],
  ] as const) {
    seller.setNow(NOW);
    const { client, requests, notices } = promoClient(seller, code, refusal);
    await client.useCatalog(seller.context.catalog);
    const signed = await client.requestOffer({
      ...seller.request.params,
      priceCeilings,
    });
    assert.equal(signed.offer.prices.inputAtomicPerMtok, '1');
    assert.deepEqual(
      requests.map(({ params }) => [params.promoCode, params.priceCeilings]),
      sent,
    );
    assert.deepEqual(notices, [false]);
  }
});
