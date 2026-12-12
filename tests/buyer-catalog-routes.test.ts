import assert from 'node:assert/strict';
import test from 'node:test';

import {
  catalogModelRoutes,
  createCatalogRoutes,
} from '@gyblos/buyer/catalog-routes';
import { CATALOG_ROUTES, FREE_BUYER_CODES } from '@gyblos/buyer/constants';
import {
  BuyerSelectionError,
  parseBuyerSelectionConfig,
} from '@gyblos/buyer/selection-config';
import {
  CATALOG_STATE,
  emptyCatalog,
  type AnnouncedModel,
  type NetworkCatalog,
} from '@gyblos/node/catalog-model';

import { selectionFixture } from './support/buyer-selection';

function announced(
  modelId: string,
  extra: Partial<AnnouncedModel> = {},
): AnnouncedModel {
  return {
    modelId,
    variant: null,
    quantization: null,
    contextTokens: 4096,
    announcements: 1,
    expiresAt: Number.MAX_SAFE_INTEGER,
    free: true,
    inputAtomicPerMtok: '0',
    outputAtomicPerMtok: '0',
    ...extra,
  };
}

function catalog(models: AnnouncedModel[]): NetworkCatalog {
  return {
    state: CATALOG_STATE.READY,
    query: '',
    checkedAt: 1,
    models,
    truncated: false,
  };
}

void test('each free catalog model is a route named after it, with its variant and quantization; paid rows are not routes', () => {
  const routes = catalogModelRoutes(
    [
      announced('qwen3-0.6b'),
      announced('llama-3.3-70b', { variant: 'instruct' }),
      announced('llama-3.3-70b', {
        variant: 'instruct',
        quantization: 'Q4_K_M',
      }),
      announced('paid-model', {
        free: false,
        inputAtomicPerMtok: '5',
        outputAtomicPerMtok: '7',
        offerId: 'offer',
        sellerFingerprint: 'abcd…wxyz',
      }),
    ],
    512,
  );
  assert.deepEqual(routes, [
    {
      id: 'qwen3-0.6b',
      aliases: [],
      selection: { modelId: 'qwen3-0.6b', variant: null, quantization: null },
      maxTokens: 512,
    },
    {
      id: 'llama-3.3-70b:instruct',
      aliases: [],
      selection: {
        modelId: 'llama-3.3-70b',
        variant: 'instruct',
        quantization: null,
      },
      maxTokens: 512,
    },
    {
      id: 'llama-3.3-70b:instruct@Q4_K_M',
      aliases: [],
      selection: {
        modelId: 'llama-3.3-70b',
        variant: 'instruct',
        quantization: 'Q4_K_M',
      },
      maxTokens: 512,
    },
  ]);
});

void test('a catalog name the buyer cannot send as `model` is left out instead of failing the whole list', () => {
  const routes = catalogModelRoutes(
    [announced('bad name with spaces'), announced('ok-model')],
    100,
  );
  assert.deepEqual(
    routes.map((route) => route.id),
    ['ok-model'],
  );
});

void test('the whole catalog is read at most once per refresh period', async () => {
  let clock = 1_000_000;
  let reads = 0;
  const routes = createCatalogRoutes({
    read: async () => {
      reads += 1;
      return catalog([announced('a')]);
    },
    now: () => clock,
    maxTokens: 64,
  });
  assert.equal((await routes.routes()).length, 1);
  clock += CATALOG_ROUTES.refreshMs - 1;
  await routes.routes();
  assert.equal(reads, 1);
  clock += 1;
  await routes.routes();
  assert.equal(reads, 2);
});

void test('requests that arrive while one read is running share that read', async () => {
  let reads = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const routes = createCatalogRoutes({
    read: async () => {
      reads += 1;
      await gate;
      return catalog([announced('a')]);
    },
    now: () => 0,
    maxTokens: 64,
  });
  const pending = [routes.routes(), routes.routes(), routes.routes()];
  release();
  const answers = await Promise.all(pending);
  assert.equal(reads, 1);
  assert.ok(answers.every((answer) => answer.length === 1));
});

void test('a catalog that cannot be read and has no earlier snapshot is unavailable, not an empty list', async () => {
  const routes = createCatalogRoutes({
    read: async () => emptyCatalog(CATALOG_STATE.ERROR),
    now: () => 0,
    maxTokens: 64,
  });
  await assert.rejects(routes.routes(), {
    code: FREE_BUYER_CODES.UNAVAILABLE,
  });
});

void test('after a failed refresh the last snapshot keeps serving, and the next request reads the catalog again', async () => {
  let clock = 0;
  let reads = 0;
  let fail = false;
  const routes = createCatalogRoutes({
    read: async () => {
      reads += 1;
      return fail
        ? emptyCatalog(CATALOG_STATE.ERROR)
        : catalog([announced('a')]);
    },
    now: () => clock,
    maxTokens: 64,
  });
  await routes.routes();
  fail = true;
  clock += CATALOG_ROUTES.refreshMs;
  assert.deepEqual(
    (await routes.routes()).map((route) => route.id),
    ['a'],
  );
  assert.equal(reads, 2);
  await routes.routes();
  assert.equal(reads, 3);
});

void test('catalog routes are opt-in: they need discovery and cannot be combined with a configured model list', async (t) => {
  const host = await selectionFixture();
  t.after(host.wire.close);
  const models = [
    {
      id: 'qwen3-0.6b',
      aliases: [],
      selection: host.config.request.selection,
      maxTokens: 100,
    },
  ];
  assert.throws(
    () => parseBuyerSelectionConfig({ ...host.config, catalogModels: true }),
    BuyerSelectionError,
  );
  assert.throws(
    () =>
      parseBuyerSelectionConfig({
        ...host.config,
        catalogModels: true,
        discovery: { baseUrl: 'https://index.example' },
        models,
      }),
    BuyerSelectionError,
  );
  const config = parseBuyerSelectionConfig({
    ...host.config,
    catalogModels: true,
    discovery: { baseUrl: 'https://index.example' },
  });
  assert.equal(config.catalogModels, true);
});
