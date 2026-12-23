import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CATALOG_SORT,
  catalogGroups,
  EVERY_MODEL,
  nextSort,
  toggleCompared,
} from '@gyblos/desktop/catalog-filters';
import type { CatalogModel } from '@gyblos/desktop/model-types';
import { MODEL_SOURCE } from '@gyblos/desktop/ui-constants';

const offer = (
  id: string,
  name: string,
  input: number,
  extra: Partial<CatalogModel> = {},
): CatalogModel => ({
  id,
  name,
  family: 'Seller ' + id,
  context: '',
  contextTokens: 32_768,
  category: 'Everyday',
  providers: 1,
  input,
  output: input * 2,
  free: input === 0,
  source: MODEL_SOURCE.ANNOUNCED,
  ...extra,
});
const models = [
  offer('a', 'qwen3-0.6b', 0),
  offer('b', 'qwen3-0.6b', 0.3, { contextTokens: 16_384 }),
  offer('c', 'qwen3-32b', 0.5, { variant: 'instruct' }),
  offer('d', 'llama-3.2-3b', 0.1, { providers: 4 }),
  offer('e', 'house-blend-7b', 0.2),
];
const names = (filters: Partial<typeof EVERY_MODEL>, favorites = ['none']) =>
  catalogGroups(models, { ...EVERY_MODEL, ...filters }, new Set(favorites)).map(
    (group) => group.name,
  );

void test('the model list has one row per model and sorts it both ways', () => {
  assert.deepEqual(names({}), [
    'llama-3.2-3b',
    'qwen3-0.6b',
    'qwen3-32b',
    'house-blend-7b',
  ]);
  assert.deepEqual(names({ sort: CATALOG_SORT.CHEAPEST }), [
    'qwen3-0.6b',
    'llama-3.2-3b',
    'house-blend-7b',
    'qwen3-32b',
  ]);
  assert.equal(names({ sort: CATALOG_SORT.PRICIEST })[0], 'qwen3-32b');
  assert.equal(names({ sort: CATALOG_SORT.NAME })[0], 'house-blend-7b');
  assert.equal(names({ sort: CATALOG_SORT.NAME_REVERSED })[0], 'qwen3-32b');
});

void test('model filters combine: free, favorites, lab, variant, context and search', () => {
  assert.deepEqual(names({ free: true }), ['qwen3-0.6b']);
  assert.deepEqual(names({ favorites: true }, ['qwen3-32b']), ['qwen3-32b']);
  assert.deepEqual(names({ lab: 'Qwen' }), ['qwen3-0.6b', 'qwen3-32b']);
  assert.deepEqual(names({ lab: 'Other' }), ['house-blend-7b']);
  assert.deepEqual(names({ variant: 'instruct' }), ['qwen3-32b']);
  assert.deepEqual(names({ query: ' qwen3 32B ' }), ['qwen3-32b']);
  assert.deepEqual(names({ lab: 'Qwen', free: true, context: '32K+' }), [
    'qwen3-0.6b',
  ]);
  const [small] = catalogGroups(
    models,
    { ...EVERY_MODEL, context: '32K+', query: '0.6b' },
    new Set(),
  );
  assert.deepEqual(
    small?.offers.map(({ id }) => id),
    ['a'],
  );
});

void test('a column heading sorts one way, then the other', () => {
  const byName = nextSort(CATALOG_SORT.OFFERS, CATALOG_SORT.NAME);
  assert.equal(byName, CATALOG_SORT.NAME);
  assert.equal(nextSort(byName, CATALOG_SORT.NAME), CATALOG_SORT.NAME_REVERSED);
  const byPrice = nextSort(byName, CATALOG_SORT.CHEAPEST);
  assert.equal(byPrice, CATALOG_SORT.CHEAPEST);
  assert.equal(nextSort(byPrice, CATALOG_SORT.CHEAPEST), CATALOG_SORT.PRICIEST);
});

void test('a comparison holds up to three models', () => {
  assert.deepEqual(toggleCompared(['a', 'b'], 'c'), ['a', 'b', 'c']);
  assert.deepEqual(toggleCompared(['a', 'b', 'c'], 'd'), ['a', 'b', 'c']);
  assert.deepEqual(toggleCompared(['a', 'b', 'c'], 'b'), ['a', 'c']);
});
