import assert from 'node:assert/strict';
import test from 'node:test';

import { createBuyerControlClient } from '@gyblos/buyer/control';
import {
  acceptControlQuote,
  createControlQuote,
} from '@gyblos/core/control-quotes';
import { PromoRedemptionLedger } from '@gyblos/core/promo-codes';
import { createSellerControlService } from '@gyblos/node/control';
import { CONTROL_CODES, PROMO_CODE } from '@gyblos/protocol/constants';
import { parseOfferQuery } from '@gyblos/protocol/control-requests';
import { parseControlResponse } from '@gyblos/protocol/control-response';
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

void test('refused and unsigned quotes leave the promo available', async () => {
  const f = await controlFixture();
  f.setNow(NOW);
  const ledger = new PromoRedemptionLedger();
  f.context.promoLedger = ledger;
  const request = withCode(f, await codeFor(f, 5000));
  await assert.rejects(
    createControlQuote(
      {
        ...request,
        params: {
          ...request.params,
          priceCeilings: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
        },
      },
      f.context,
      f.ownerSigner,
    ),
  );
  assert.equal(ledger.bound('cd'.repeat(PROMO_CODE.nonceBytes)), undefined);
  await assert.rejects(
    createControlQuote(request, f.context, async () => {
      throw new Error('signing unavailable');
    }),
  );
  assert.equal(ledger.bound('cd'.repeat(PROMO_CODE.nonceBytes)), undefined);
});

void test('only the issuing owner receives the code and a promo refusal retries once within the same ceilings', async () => {
  const owner = await controlFixture();
  const other = await controlFixture();
  const code = await codeFor(owner, 5000);
  for (const [seller, refusal] of [
    [other, CONTROL_CODES.POLICY],
    [owner, CONTROL_CODES.POLICY],
    [owner, CONTROL_CODES.INVALID],
    [owner, CONTROL_CODES.BUSY],
  ] as const) {
    seller.setNow(NOW);
    const requests: OfferQuery[] = [];
    const client = createBuyerControlClient(
      {
        remoteNodeId: seller.context.nodeId,
        localNodeId: seller.request.params.buyerNodeId,
        close: async () => {},
        exchange: async (value) => {
          const query = parseOfferQuery(value);
          requests.push(query);
          const header = { version: query.version, requestId: query.requestId };
          if (query.params.promoCode)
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
      { ...seller.trust(), now: seller.context.now, promoCode: code },
    );
    await client.useCatalog(seller.context.catalog);
    if (refusal === CONTROL_CODES.BUSY) {
      await assert.rejects(client.requestOffer(seller.request.params), {
        code: refusal,
      });
      assert.equal(requests.length, 1);
    } else {
      const signed = await client.requestOffer(seller.request.params);
      assert.deepEqual(
        requests.map((q) => q.params.promoCode),
        seller === other ? [undefined] : [code, undefined],
      );
      assert.deepEqual(signed.offer.prices, {
        inputAtomicPerMtok: '1',
        outputAtomicPerMtok: '2',
      });
      assert.equal(
        new Set(requests.map((q) => q.requestId)).size,
        requests.length,
      );
      for (const q of requests)
        assert.deepEqual(
          q.params.priceCeilings,
          seller.request.params.priceCeilings,
        );
    }
  }
});

void test('the control handler classifies a non-JSON promo payload as INVALID_PROMO_CODE', async () => {
  const f = await controlFixture(true);
  const service = createSellerControlService({
    context: f.context,
    nodeSigner: f.nodeSigner,
    ownerSigner: f.ownerSigner,
  });
  const code = (await codeFor(f, 5000)).split('.');
  code[1] = btoa('invalid');
  const reply = await service.respond(
    withCode(f, code.join('.')),
    f.request.params.buyerNodeId,
    new AbortController().signal,
  );
  assert.equal(
    parseControlResponse(reply).error?.code,
    CONTROL_CODES.INVALID_PROMO,
  );
});

void test('a catalog rotated during signing leaves the signed but stale promo unclaimed', async () => {
  const f = await controlFixture(true);
  f.setNow(NOW);
  const ledger = new PromoRedemptionLedger();
  let current = f.context.catalog;
  const service = createSellerControlService({
    context: { ...f.context, promoLedger: ledger },
    nodeSigner: f.nodeSigner,
    ownerSigner: async (bytes) => {
      current = { ...current };
      return f.ownerSigner(bytes);
    },
    records: {
      current: () => current,
      refresh: async () => current,
      presence: async () => current,
      withdraw: async () => undefined,
    },
  });
  const reply = await service.respond(
    withCode(f, await codeFor(f, 10000)),
    f.request.params.buyerNodeId,
    new AbortController().signal,
  );
  assert.equal(parseControlResponse(reply).error?.code, CONTROL_CODES.STALE);
  assert.equal(ledger.bound('cd'.repeat(PROMO_CODE.nonceBytes)), undefined);
});
