import assert from 'node:assert/strict';
import test from 'node:test';

import { addressLookup } from '@gyblos/explorer/address-lookup';
import { addressHref } from '@gyblos/explorer/config';
import {
  modelFromSlug,
  modelHref,
  modelListed,
  modelUnseen,
} from '@gyblos/explorer/offers';
import { directoryHref, rangeOf, readQuery } from '@gyblos/explorer/paging';
import { sellerFace, sellerHref } from '@gyblos/explorer/seller-identity';
import { pagePath } from '@gyblos/explorer/seller-page';

void test('model links preserve namespace, variant, quantization and range through navigation', () => {
  const model = { modelId: 'lab/éclair', variant: null, quantization: 'Q4/K' };
  const url = new URL(modelHref(model, 7), 'https://explorer.example');
  assert.equal(url.searchParams.get('range'), '7');
  assert.deepEqual(modelFromSlug(url.pathname.split('/')[2]!), model);
  assert.equal(pagePath(url.pathname), url.pathname);
  assert.notEqual(
    modelHref(model),
    modelHref({ ...model, variant: 'instruct' }),
  );
  assert.equal(modelFromSlug('not-a-model'), null);
});

void test('address links keep users inside the Explorer', () => {
  assert.equal(addressHref('abc'), '/addresses/abc');
});

void test('a seller keeps its face across lists and profile views', () => {
  const node = 'a'.repeat(64);
  assert.deepEqual(sellerFace(node), sellerFace(node));
  assert.notDeepEqual(sellerFace(node), sellerFace('b'.repeat(64)));
});

void test('a model drilldown keeps the same window on seller profiles', () => {
  const url = new URL(
    modelHref({ modelId: 'tiny', variant: null, quantization: null }, 7),
    'https://explorer.example',
  );
  const query = readQuery(url.searchParams, url.pathname);
  assert.equal(rangeOf(query, 'models'), 7);
  const sellerUrl = new URL(sellerHref('a'.repeat(64), query), url);
  const seller = readQuery(sellerUrl.searchParams, sellerUrl.pathname);
  assert.equal(sellerUrl.searchParams.has('closed'), false);
  assert.equal(rangeOf(seller, 'activity'), 7);
});

void test('address lookup accepts canonical Solana keys even outside the latest transactions', () => {
  const wallet = 'CQ3znZDWsSH6unNaov2aizowCueQPFozRUyRrMuyuJde';
  assert.equal(addressLookup(wallet), wallet);
  assert.equal(addressLookup('1'.repeat(32)), '1'.repeat(32));
  assert.equal(addressLookup('1'.repeat(44)), null);
  assert.equal(addressLookup('CQ3z…uJde'), null);
});

void test('entity directory links retain the viewed activity window and discard detail pagination', () => {
  for (const path of ['/models', '/sellers'] as const) {
    const detail = readQuery(
      { closed: '1', modelsRange: '7', modelsPage: '2' },
      '/models/example',
    );
    const target = new URL(
      directoryHref(path, detail, 'models'),
      'https://explorer.example',
    );
    assert.equal(target.pathname, path);
    assert.equal(target.searchParams.has('modelsPage'), false);
    const list = readQuery(target.searchParams, path);
    assert.equal(target.searchParams.has('closed'), false);
    assert.equal(list.days, 7);
  }
});

void test('a model absent from catalog and offers is unlisted, present ones are listed', () => {
  const model = { modelId: 'qwen3:8b', variant: null, quantization: null };
  const other = {
    modelId: 'attacker text here',
    variant: null,
    quantization: null,
  };
  const sellers = [
    {
      models: [
        {
          modelId: 'qwen3:8b',
          variant: null,
          quantization: null,
          contextTokens: 8,
          pricing: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
        },
      ],
    },
  ];
  const snapshot = {
    error: null,
    models: {},
    sellers,
  } as never;
  assert.equal(modelListed(snapshot, model), true);
  assert.equal(modelListed(snapshot, other), false);
  const cataloged = {
    error: null,
    models: { 'attacker text here': null },
    sellers: [],
  } as never;
  assert.equal(modelListed(cataloged, other), true);
  assert.equal(
    modelListed({ error: 'x', models: {}, sellers: [] } as never, other),
    false,
  );
  const crafted = {
    modelId: 'qwen3:8b',
    variant: 'claim-airdrop-now',
    quantization: null,
  };
  const catalogedBase = {
    error: null,
    models: { 'qwen3:8b': null },
    sellers,
  } as never;
  assert.equal(modelListed(catalogedBase, crafted), false);
  assert.equal(modelListed(catalogedBase, model), true);
  const emptyVariant = { modelId: 'qwen3:8b', variant: '', quantization: null };
  assert.equal(modelListed(catalogedBase, emptyVariant), false);
  const exactVariant = {
    error: null,
    models: {},
    sellers: [
      {
        models: [
          {
            modelId: 'qwen3:8b',
            variant: 'claim-airdrop-now',
            quantization: null,
            contextTokens: 8,
            pricing: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
          },
        ],
      },
    ],
  } as never;
  assert.equal(modelListed(exactVariant, crafted), true);
});

void test('a never-published identity is unseen, evidence or upstream error keeps it visible', () => {
  assert.equal(
    modelUnseen({ listed: false, collectorError: false, active: false }),
    true,
  );
  assert.equal(
    modelUnseen({ listed: true, collectorError: false, active: false }),
    false,
  );
  assert.equal(
    modelUnseen({ listed: false, collectorError: false, active: true }),
    false,
  );
  assert.equal(
    modelUnseen({ listed: false, collectorError: true, active: false }),
    false,
  );
});
