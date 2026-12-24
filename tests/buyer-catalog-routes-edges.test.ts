import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createCatalogRoutes,
  listCatalogRoutes,
  routedSettings,
  type CatalogRoutes,
} from '@gyblos/buyer/catalog-routes';
import { CATALOG_ROUTES, FREE_BUYER_CODES } from '@gyblos/buyer/constants';
import { FreeBuyerError } from '@gyblos/buyer/free-chat';
import { servedCatalog } from '@gyblos/buyer/known-routes';
import type { KnownAnswer } from '@gyblos/buyer/known-sellers';
import type { ModelRoute } from '@gyblos/buyer/model-routes';
import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { DEVNET } from '@gyblos/config';
import { CATALOG_STATE, type NetworkCatalog } from '@gyblos/node/catalog-model';
import { MODEL_IDS } from '@gyblos/protocol/constants';

import { selectionFixture } from './support/buyer-selection';
import {
  announced,
  catalog,
  routesFor,
} from './support/catalog-routes-fixtures';
import {
  DISCOVERY_BASE,
  DISCOVERY_NOW,
  jsonResponse,
  pricedSeller,
  sellersBody,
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

const NOBODY =
  'No seller is offering this model right now; try again later or choose another model.';
const listing = (
  read: (failed: (model: string) => void) => NetworkCatalog,
  paid = false,
) =>
  createCatalogRoutes({
    read: async (_signal, onReadFailure) => read(onReadFailure),
    now: () => 0,
    maxTokens: 64,
    paid,
  });
const empty = (truncated = false): NetworkCatalog => ({
  ...catalog([]),
  state: CATALOG_STATE.EMPTY,
  truncated,
});
const refusal = (catalogRoutes: CatalogRoutes) =>
  routedSettings({ catalogRoutes }).then(
    () => assert.fail('a model was listed'),
    (error: unknown) => {
      assert.ok(error instanceof FreeBuyerError);
      return [error.code, error.param, error.detail];
    },
  );

void test('an empty list says that no seller is offering the model, with the same code', async () => {
  assert.deepEqual(await refusal(listing(() => empty())), [
    FREE_BUYER_CODES.MODEL,
    'model',
    NOBODY,
  ]);
});

void test('the list that the buyer serves says the same, unless it knows a seller that is not listed', async (t) => {
  let status = 200;
  t.mock.method(globalThis, 'fetch', async () =>
    jsonResponse(status, { models: [], generatedAt: DISCOVERY_NOW }),
  );
  const host = await selectionFixture();
  t.after(host.wire.close);
  const config = parseBuyerSelectionConfig({
    ...host.config,
    catalogModels: true,
    discovery: { baseUrl: DISCOVERY_BASE },
  });
  const { selection } = config.request;
  const known = { owner: 'owner', nodeId: 'seller', selection, answeredAt: 0 };
  const served = (sellers: KnownAnswer[]) => {
    const { catalogRoutes }: { catalogRoutes?: CatalogRoutes } = servedCatalog(
      config,
      undefined,
      async () => sellers,
    );
    assert.ok(catalogRoutes);
    return catalogRoutes;
  };
  const nobody = served([]);
  assert.equal((await refusal(nobody))[2], NOBODY);
  assert.equal((await refusal(served([known])))[2], 'model must be one of: ');
  status = 500;
  t.mock.method(Date, 'now', () => performance.timeOrigin + 60 * 60_000);
  assert.equal((await refusal(nobody))[2], 'model must be one of: ');
});

void test('a list that is empty only for this buyer never says that no seller offers the model', async () => {
  const priced = announced('m', { free: false, inputAtomicPerMtok: '5' });
  for (const catalogRoutes of [
    listing(() => catalog([priced])),
    listing(() => catalog([priced]), true),
    listing(() => empty(true)),
  ])
    assert.deepEqual(await refusal(catalogRoutes), [
      FREE_BUYER_CODES.MODEL,
      'model',
      'model must be one of: ',
    ]);
});

void test('the agent catalog refuses an index that lists no models', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    jsonResponse(200, { models: [], generatedAt: DISCOVERY_NOW }),
  );
  for (const maxAtomic of ['0', '60'])
    await assert.rejects(
      listCatalogRoutes(
        { network: DEVNET, maxTokens: 64, maxAtomic },
        { baseUrl: DISCOVERY_BASE },
      ),
      { code: FREE_BUYER_CODES.UNAVAILABLE },
    );
});

void test('the agent catalog lists the owner view: a paid-only model only while Paid Auto is on', async (t) => {
  const paid = await pricedSeller(MODEL_IDS.QWEN3_0_6B, '5');
  t.mock.method(Date, 'now', () => DISCOVERY_NOW);
  t.mock.method(globalThis, 'fetch', async (url: string | URL) =>
    new URL(url).pathname.endsWith('/models')
      ? jsonResponse(200, {
          models: [{ id: MODEL_IDS.QWEN3_0_6B, sellers: 1 }],
          generatedAt: DISCOVERY_NOW,
        })
      : jsonResponse(200, sellersBody([paid.signed])),
  );
  const request = { network: DEVNET, maxTokens: 64, maxAtomic: '60' };
  const routes = await listCatalogRoutes(request, {
    baseUrl: DISCOVERY_BASE,
    paidAuto: true,
  });
  assert.deepEqual(
    routes.map((route) => route.selection.modelId),
    [MODEL_IDS.QWEN3_0_6B],
  );
  await assert.rejects(
    listCatalogRoutes(request, { baseUrl: DISCOVERY_BASE }),
    { code: FREE_BUYER_CODES.UNAVAILABLE },
  );
});

void test('the agent catalog lists a paid-only model with Paid Auto on', async (t) => {
  const paid = await pricedSeller(MODEL_IDS.DEEPSEEK_V4_1_FLASH_1214, '5');
  t.mock.method(Date, 'now', () => DISCOVERY_NOW);
  t.mock.method(globalThis, 'fetch', async (url: string | URL) =>
    new URL(url).pathname.endsWith('/models')
      ? jsonResponse(200, {
          models: [{ id: MODEL_IDS.DEEPSEEK_V4_1_FLASH_1214, sellers: 1 }],
          generatedAt: DISCOVERY_NOW,
        })
      : jsonResponse(200, sellersBody([paid.signed])),
  );
  const routes = await listCatalogRoutes(
    { network: DEVNET, maxTokens: 64, maxAtomic: '60' },
    { baseUrl: DISCOVERY_BASE, paidAuto: true },
  );
  assert.deepEqual(
    routes.map((route) => route.selection.modelId),
    [MODEL_IDS.DEEPSEEK_V4_1_FLASH_1214],
  );
});

void test('catalog routes come out in name order, whatever order the index lists the models in', async () => {
  const forward = await routesFor([announced('b'), announced('a')], 64);
  const backward = await routesFor([announced('a'), announced('b')], 64);
  assert.deepEqual(
    forward.map((route) => route.id),
    ['a', 'b'],
  );
  assert.deepEqual(
    backward.map((route) => route.id),
    ['a', 'b'],
  );
});

void test('a free route is dropped when a paid listing claims its name for another model', async () => {
  const routes = await routesFor(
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
void test('routes without a caller scope show only the free catalog routes', async () => {
  const routes = await routesFor(
    [
      announced('a'),
      announced('b', {
        free: false,
        inputAtomicPerMtok: '5',
        outputAtomicPerMtok: '5',
      }),
    ],
    64,
    true,
  );
  const settings = await routedSettings<{
    models?: readonly ModelRoute[];
    catalogRoutes?: CatalogRoutes;
  }>({
    catalogRoutes: { routes: async () => routes },
  });
  assert.deepEqual(
    settings.models?.map((route) => route.id),
    ['a'],
  );
});

void test('routes without a caller scope are marked free-only, including a route that also has a paid offer', async () => {
  const routes = await routesFor(
    [
      announced('a'),
      announced('a', {
        free: false,
        inputAtomicPerMtok: '5',
        outputAtomicPerMtok: '5',
      }),
    ],
    64,
    true,
  );
  assert.deepEqual(routes[0]?.offers, { free: true, paid: true });
  const settings = await routedSettings<{
    models?: readonly ModelRoute[];
    catalogRoutes?: CatalogRoutes;
  }>({
    catalogRoutes: { routes: async () => routes },
  });
  assert.deepEqual(
    settings.models?.map((route) => route.freeOnly),
    [true],
  );
});
