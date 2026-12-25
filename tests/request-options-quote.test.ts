import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  acceptControlQuote,
  createControlQuote,
} from '@gyblos/core/control-quotes';
import {
  CONTROL_CODES,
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
