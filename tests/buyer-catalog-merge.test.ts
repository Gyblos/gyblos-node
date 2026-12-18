import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  catalogServed,
  mergeConfiguredRoutes,
} from '@gyblos/buyer/catalog-routes';
import { BUYER_DISCOVERY } from '@gyblos/buyer/constants';
import type { ModelRoute } from '@gyblos/buyer/model-routes';

const selection = (modelId: string) => ({
  modelId,
  variant: null,
  quantization: null,
});

function catalogRoute(id: string, free: boolean): ModelRoute {
  return {
    id,
    aliases: [],
    selection: selection(id),
    maxTokens: 512,
    offers: { free, paid: !free },
  };
}

const SELLER = {
  owner: 'owner',
  nodeId: 'node',
  relayUrl: null,
  directAddresses: [],
};
const INDEX = {
  baseUrl: 'https://index.example',
  maxPages: BUYER_DISCOVERY.maxPages,
};
const OPEN = { ...INDEX, open: true as const };

void test('the catalog is served with open discovery and no pinned seller, or with catalog_models on any discovery', () => {
  assert.equal(catalogServed({ discovery: OPEN, sellers: [] }), true);
  assert.equal(
    catalogServed({
      catalogModels: true,
      discovery: INDEX,
      sellers: [SELLER],
    }),
    true,
  );
  assert.equal(
    catalogServed({ discovery: OPEN, sellers: [SELLER] }),
    false,
    'a configured seller pins the routes',
  );
  assert.equal(
    catalogServed({ discovery: OPEN, sellers: [], pinnedNodeId: 'node' }),
    false,
    'a pinned node pins the routes',
  );
  assert.equal(
    catalogServed({
      discovery: INDEX,
      sellers: [],
    }),
    false,
    'closed discovery keeps the configured routes',
  );
  assert.equal(catalogServed({ sellers: [] }), false);
});

void test('a configured route keeps its own selection, aliases and limit, and wins over a catalog route of the same name', () => {
  const merged = mergeConfiguredRoutes(
    [catalogRoute('alpha', false), catalogRoute('beta', true)],
    [
      {
        id: 'beta',
        aliases: ['b'],
        selection: selection('custom-beta'),
        maxTokens: 64,
      },
    ],
  );
  assert.deepEqual(merged, [
    catalogRoute('alpha', false),
    {
      id: 'beta',
      aliases: ['b'],
      selection: selection('custom-beta'),
      maxTokens: 64,
      offers: { free: true, paid: false },
    },
  ]);
});

void test('a configured name the catalog does not list stays served, and a catalog name taken by an alias is left out', () => {
  const merged = mergeConfiguredRoutes(
    [catalogRoute('alpha', false), catalogRoute('gamma', false)],
    [
      {
        id: 'local',
        aliases: ['gamma'],
        selection: selection('local'),
        maxTokens: 64,
      },
    ],
  );
  assert.deepEqual(
    merged.map((route) => route.id),
    ['alpha', 'local'],
  );
});

void test('without configured routes the catalog routes are served as they are, in name order', () => {
  const catalog = [catalogRoute('alpha', false), catalogRoute('beta', true)];
  assert.deepEqual(mergeConfiguredRoutes(catalog, []), catalog);
});
