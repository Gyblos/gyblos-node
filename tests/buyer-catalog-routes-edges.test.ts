import assert from 'node:assert/strict';
import test from 'node:test';

import {
  catalogModelRoutes,
  createCatalogRoutes,
  routedSettings,
} from '@gyblos/buyer/catalog-routes';
import { CATALOG_ROUTES } from '@gyblos/buyer/constants';
import type { NetworkCatalog } from '@gyblos/node/catalog-model';

import { announced, catalog } from './support/catalog-routes-fixtures';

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

void test('a catalog read that rejects after its chat expired is handled, not left as an unhandled rejection', async () => {
  const unhandled: unknown[] = [];
  const record = (reason: unknown) => {
    unhandled.push(reason);
  };
  process.on('unhandledRejection', record);
  try {
    const controller = new AbortController();
    controller.abort();
    const catalogRoutes = {
      routes: () => Promise.reject(new Error('read failed')),
    };
    await assert.rejects(routedSettings({ catalogRoutes }, controller.signal), {
      name: 'AbortError',
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', record);
  }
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
