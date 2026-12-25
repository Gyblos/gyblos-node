import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  acceptControlQuote,
  createControlQuote,
} from '@gyblos/core/control-quotes';
import { quoteModel } from '@gyblos/node/control-offers';
import {
  CONTROL_CODES,
  OFFER_PRICING_KINDS,
  REQUEST_OPTIONS,
  type RequestOption,
} from '@gyblos/protocol/constants';
import { signOfferV2 } from '@gyblos/protocol/offer-v2';

import { controlFixture } from './support/control-fixture';

async function asking(options?: string[], served?: readonly RequestOption[]) {
  const fixture = await controlFixture();
  const { request, context, ownerSigner, trust } = fixture;
  if (options) request.params.options = options;
  context.models = context.models.map((model) => ({
    ...model,
    ...(served ? { options: served } : {}),
  }));
  const quote = await createControlQuote(request, context, ownerSigner);
  return { request, quote, trust, ownerSigner };
}

void test('a quote signs the asked options that the offer serves, in the order they were asked', async () => {
  const { quote, request, trust } = await asking(
    ['seed', 'later_option', 'temperature', 'top_p'],
    [REQUEST_OPTIONS.TEMPERATURE, REQUEST_OPTIONS.SEED],
  );
  assert.deepEqual(quote.offer.options, ['seed', 'temperature']);
  const accepted = await acceptControlQuote(quote, request, trust());
  assert.deepEqual(accepted.options, ['seed', 'temperature']);
});

void test("the owner's list reaches the signed quote", async () => {
  const { request, context, ownerSigner } = await controlFixture();
  request.params.options = ['seed', 'temperature'];
  context.models = context.models.map((model) =>
    quoteModel({
      ...model,
      offer: {
        kind: OFFER_PRICING_KINDS.PAID,
        modelId: model.selection.modelId,
        reasoning: model.reasoning,
        prices: { inputAtomicPerMtok: '1', outputAtomicPerMtok: '2' },
        options: [REQUEST_OPTIONS.TEMPERATURE],
      },
      readiness: context.readiness,
    }),
  );
  const { offer } = await createControlQuote(request, context, ownerSigner);
  assert.deepEqual(offer.options, [REQUEST_OPTIONS.TEMPERATURE]);
});

void test('a quote stays without options when none was asked or none is served', async () => {
  for (const [options, served] of [
    [undefined, Object.values(REQUEST_OPTIONS)],
    [['temperature'], undefined],
    [['temperature'], []],
    [['temperature'], [REQUEST_OPTIONS.SEED]],
  ] as const) {
    const { quote, request, trust } = await asking(
      options && [...options],
      served,
    );
    assert.equal(Object.hasOwn(quote.offer, 'options'), false);
    await acceptControlQuote(quote, request, trust());
  }
});

void test('a buyer refuses an offer that claims an option it did not ask for', async () => {
  for (const options of [undefined, ['seed']]) {
    const { quote, request, trust, ownerSigner } = await asking(options);
    const claimed = await signOfferV2(
      { ...quote.offer, options: ['temperature'] },
      ownerSigner,
    );
    await assert.rejects(acceptControlQuote(claimed, request, trust()), {
      code: CONTROL_CODES.POLICY,
    });
  }
});
