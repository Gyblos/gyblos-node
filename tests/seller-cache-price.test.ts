import assert from 'node:assert/strict';
import test from 'node:test';

import { parseNodeConfig } from '@gyblos/node/node-config';
import { listedPrices } from '@gyblos/node/seller-offer';
import { sellerSettings } from '@gyblos/node/seller-settings';

import { BASE, offer } from './support/node-config-fixtures';

function configured(cached?: string) {
  const field =
    cached === undefined ? '' : `cached_input_per_mtok = "${cached}",`;
  const file = parseNodeConfig(
    BASE +
      offer({
        model: 'qwen3:0.6b',
        pricing: `price = { input_per_mtok = "1", ${field} output_per_mtok = "2", currency = "USDC" }`,
      }),
  );
  assert.ok(file.ok);
  const served = sellerSettings(file.config, {}, { paidSelling: true })
    .offers[0]!.offer;
  assert.equal(served.kind, 'paid');
  return served;
}

void test('seller prices retain zero, canonical precision and omitted cache pricing', () => {
  const legacy = configured();
  assert.equal('cachedInputAtomicPerMtok' in legacy.prices, false);
  assert.equal('cachedInputAtomicPerMtok' in listedPrices(legacy), false);
  for (const [raw, net, gross] of [
    ['0.0', '0', '0'],
    ['0.0000010', '1', '2'],
    ['0.010', '10000', '10400'],
    ['1', '1000000', '1040000'],
  ] as const) {
    const seller = configured(raw);
    assert.deepEqual(seller.prices, {
      ...legacy.prices,
      cachedInputAtomicPerMtok: net,
    });
    assert.deepEqual(listedPrices(seller), {
      ...listedPrices(legacy),
      cachedInputAtomicPerMtok: gross,
    });
    assert.deepEqual(listedPrices(seller, 0), seller.prices);
  }
});

void test('a seller accepts negotiated cache and window options without requiring them from earlier buyers', async () => {
  const { servesOptions } = await import('@gyblos/node/seller-offer');
  const { CACHE_USAGE_OPTION } = await import('@gyblos/protocol/constants');
  const { SESSION_BLOCKS } = await import('@gyblos/protocol/session-blocks');
  const { controlFixture } = await import('./support/control-fixture');
  const { createControlQuote } = await import('@gyblos/core/control-quotes');
  const f = await controlFixture();
  const { offer } = await createControlQuote(
    f.request,
    f.context,
    f.ownerSigner,
  );
  const seller = configured();
  assert.equal(servesOptions(seller, offer), true);
  assert.equal(
    servesOptions(seller, { ...offer, options: [CACHE_USAGE_OPTION] }),
    true,
  );
  for (const options of [
    [SESSION_BLOCKS.windowOption],
    [SESSION_BLOCKS.windowOption, CACHE_USAGE_OPTION],
  ])
    assert.equal(servesOptions(seller, { ...offer, options }), true);
  assert.equal(
    servesOptions(seller, { ...offer, options: ['unknown'] }),
    false,
  );
});
