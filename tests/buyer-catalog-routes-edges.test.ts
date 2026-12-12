import assert from 'node:assert/strict';
import test from 'node:test';

import {
  catalogModelRoutes,
  createCatalogRoutes,
  listCatalogRoutes,
  routedSettings,
} from '@gyblos/buyer/catalog-routes';
import { CATALOG_ROUTES, FREE_BUYER_CODES } from '@gyblos/buyer/constants';
import type { ModelRoute } from '@gyblos/buyer/model-routes';
import { DEVNET } from '@gyblos/config';
import type { NetworkCatalog } from '@gyblos/node/catalog-model';

import { announced, catalog } from './support/catalog-routes-fixtures';
import {
  DISCOVERY_BASE,
  DISCOVERY_NOW,
  jsonResponse,
} from './support/discovery-fixture';

void test('a chat that expired before its turn starts no catalog read', async () => {
  let reads = 0;
  const catalogRoutes = createCatalogRoutes({
    read: (): Promise<NetworkCatalog> => {
      reads += 1;
      return Promise.resolve(catalog([announced('a')]));
    },
    now: () => 0,
    maxTokens: 64,
  });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(routedSettings({ catalogRoutes }, controller.signal), {
    name: 'AbortError',
  });
  assert.equal(reads, 0);
});

void test('a catalog read that fails after its chat expired while the read was pending is handled, not left unhandled', async () => {
  const unhandled: unknown[] = [];
  const record = (reason: unknown) => {
    unhandled.push(reason);
  };
  process.on('unhandledRejection', record);
  try {
    const controller = new AbortController();
    let fail: (reason: Error) => void = () => undefined;
    const pending = new Promise<readonly ModelRoute[]>((_resolve, reject) => {
      fail = reject;
    });
    const waiting = routedSettings(
      { catalogRoutes: { routes: () => pending } },
      controller.signal,
    );
    controller.abort();
    await assert.rejects(waiting, { name: 'AbortError' });
    fail(new Error('read failed'));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', record);
  }
});

void test('a catalog that reads fine but lists no free route refuses the chat with a model error', async () => {
  const catalogRoutes = createCatalogRoutes({
    read: () => Promise.resolve(catalog([])),
    now: () => 0,
    maxTokens: 64,
  });
  await assert.rejects(routedSettings({ catalogRoutes }), {
    code: FREE_BUYER_CODES.MODEL,
  });
});

void test('the agent catalog refuses an index that lists no models', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    jsonResponse(200, { models: [], generatedAt: DISCOVERY_NOW }),
  );
  await assert.rejects(
    listCatalogRoutes(
      { network: DEVNET, maxTokens: 64 },
      { baseUrl: DISCOVERY_BASE },
    ),
    { code: FREE_BUYER_CODES.UNAVAILABLE },
  );
});

void test('catalog routes come out in name order, whatever order the index lists the models in', () => {
  const forward = catalogModelRoutes([announced('b'), announced('a')], 64);
  const backward = catalogModelRoutes([announced('a'), announced('b')], 64);
  assert.deepEqual(
    forward.map((route) => route.id),
    ['a', 'b'],
  );
  assert.deepEqual(
    backward.map((route) => route.id),
    ['a', 'b'],
  );
});

void test('a free route is dropped when a paid listing claims its name for another model', () => {
  const routes = catalogModelRoutes(
    [announced('llama:8b'), announced('llama', { variant: '8b', free: false })],
    64,
  );
  assert.deepEqual(routes, []);
});

void test('a held route is not re-admitted when a paid listing now claims its name during a failed read', async () => {
  let clock = 0;
  let call = 0;
  const routes = createCatalogRoutes({
    read: (_signal, onReadFailure) => {
      call += 1;
      if (call === 1)
        return Promise.resolve(catalog([announced('m', { variant: 'v' })]));
      onReadFailure('m');
      return Promise.resolve(
        catalog([announced('m', { variant: 'v', free: false })]),
      );
    },
    now: () => clock,
    maxTokens: 64,
  });
  assert.deepEqual(
    (await routes.routes()).map((route) => route.id),
    ['m:v'],
  );
  clock += CATALOG_ROUTES.refreshMs;
  assert.deepEqual(await routes.routes(), []);
});

void test('a held route is not re-admitted when two free listings now claim its name with different selections', async () => {
  let clock = 0;
  let call = 0;
  const routes = createCatalogRoutes({
    read: (_signal, onReadFailure) => {
      call += 1;
      if (call === 1)
        return Promise.resolve(catalog([announced('a', { variant: 'b:c' })]));
      onReadFailure('a');
      return Promise.resolve(
        catalog([announced('a:b', { variant: 'c' }), announced('a:b:c')]),
      );
    },
    now: () => clock,
    maxTokens: 64,
  });
  assert.deepEqual(
    (await routes.routes()).map((route) => route.id),
    ['a:b:c'],
  );
  clock += CATALOG_ROUTES.refreshMs;
  assert.deepEqual(await routes.routes(), []);
});

void test('a listing that keeps a route from a failed read is still in name order', async () => {
  let clock = 0;
  let call = 0;
  const routes = createCatalogRoutes({
    read: (_signal, onReadFailure) => {
      call += 1;
      if (call === 1)
        return Promise.resolve(catalog([announced('a'), announced('c')]));
      onReadFailure('a');
      return Promise.resolve(catalog([announced('b'), announced('c')]));
    },
    now: () => clock,
    maxTokens: 64,
  });
  assert.deepEqual(
    (await routes.routes()).map((route) => route.id),
    ['a', 'c'],
  );
  clock += CATALOG_ROUTES.refreshMs;
  assert.deepEqual(
    (await routes.routes()).map((route) => route.id),
    ['a', 'b', 'c'],
  );
});
