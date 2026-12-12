import assert from 'node:assert/strict';
import test from 'node:test';

import {
  catalogModelRoutes,
  createCatalogRoutes,
  routedSettings,
} from '@gyblos/buyer/catalog-routes';
import { CATALOG_ROUTES, FREE_BUYER_CODES } from '@gyblos/buyer/constants';
import {
  namesNoModel,
  unknownModelError,
  type ModelRoute,
} from '@gyblos/buyer/model-routes';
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
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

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

async function within<T>(work: Promise<T>, ms = 2000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('still running')), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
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

void test('the same selection announced by several sellers is one route', () => {
  const routes = catalogModelRoutes([announced('a'), announced('a')], 100);
  assert.deepEqual(
    routes.map((route) => route.id),
    ['a'],
  );
});

void test('a name that two different selections produce is left out, so no request reaches an unintended model', () => {
  const routes = catalogModelRoutes(
    [
      announced('llama3', { variant: '8b' }),
      announced('llama3:8b'),
      announced('other'),
    ],
    100,
  );
  assert.deepEqual(
    routes.map((route) => route.id),
    ['other'],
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

void test('after a catalog that cannot be read, the next request waits a retry period before reading again', async () => {
  let clock = 0;
  let reads = 0;
  const routes = createCatalogRoutes({
    read: async () => {
      reads += 1;
      return emptyCatalog(CATALOG_STATE.ERROR);
    },
    now: () => clock,
    maxTokens: 64,
  });
  await assert.rejects(routes.routes(), {
    code: FREE_BUYER_CODES.UNAVAILABLE,
  });
  await assert.rejects(routes.routes(), {
    code: FREE_BUYER_CODES.UNAVAILABLE,
  });
  assert.equal(reads, 1);
  clock += CATALOG_ROUTES.retryMs;
  await assert.rejects(routes.routes(), {
    code: FREE_BUYER_CODES.UNAVAILABLE,
  });
  assert.equal(reads, 2);
});

void test('after a failed refresh the last snapshot keeps serving, and the catalog is read again only after a retry period', async () => {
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
  assert.equal(reads, 2);
  clock += CATALOG_ROUTES.retryMs;
  await routes.routes();
  assert.equal(reads, 3);
});

void test('a catalog read that never finishes is unavailable at its deadline instead of holding the request', async () => {
  const routes = createCatalogRoutes({
    read: () => new Promise<NetworkCatalog>(() => {}),
    now: () => 0,
    maxTokens: 64,
    readMs: 20,
  });
  await assert.rejects(within(routes.routes()), {
    code: FREE_BUYER_CODES.UNAVAILABLE,
  });
});

void test('a chat that has expired stops waiting for catalog routes, so its slot is released', async () => {
  const controller = new AbortController();
  const settings = {
    catalogRoutes: {
      routes: () => new Promise<readonly ModelRoute[]>(() => {}),
    },
  };
  const waiting = routedSettings(settings, controller.signal);
  controller.abort();
  await assert.rejects(within(waiting), { name: 'AbortError' });
});

void test('a read that throws before it starts does not wedge the catalog: after a retry period the next read is used', async () => {
  let clock = 0;
  let reads = 0;
  const routes = createCatalogRoutes({
    read: () => {
      reads += 1;
      if (reads === 1) throw new Error('synchronous failure');
      return Promise.resolve(catalog([announced('a')]));
    },
    now: () => clock,
    maxTokens: 64,
  });
  await assert.rejects(routes.routes(), {
    code: FREE_BUYER_CODES.UNAVAILABLE,
  });
  clock += CATALOG_ROUTES.retryMs;
  assert.deepEqual(
    (await routes.routes()).map((route) => route.id),
    ['a'],
  );
  assert.equal(reads, 2);
});

void test('a failed catalog refresh reports one content-free diagnostic record', async () => {
  const records: DiagnosticRecord[] = [];
  const canary = 'https://index.canary.example/private-path';
  const routes = createCatalogRoutes({
    read: async () => {
      throw new Error(canary);
    },
    now: () => 0,
    maxTokens: 64,
    diagnostics: (record) => {
      records.push(record);
    },
  });
  await assert.rejects(routes.routes(), {
    code: FREE_BUYER_CODES.UNAVAILABLE,
  });
  assert.equal(records.length, 1);
  assert.equal(records[0]?.code, CATALOG_ROUTES.diagnostics.code);
  assert.equal(JSON.stringify(records).includes('canary'), false);
});

void test('a model whose read failed keeps the route it had until a read finds it again', async () => {
  let clock = 0;
  let calls = 0;
  const routes = createCatalogRoutes({
    read: async (
      _signal?: AbortSignal,
      onReadFailure?: (model: string) => void,
    ) => {
      calls += 1;
      if (calls === 1) return catalog([announced('a'), announced('b')]);
      onReadFailure?.('b');
      return catalog([announced('a')]);
    },
    now: () => clock,
    maxTokens: 64,
  });
  await routes.routes();
  clock += CATALOG_ROUTES.refreshMs;
  assert.deepEqual(
    (await routes.routes()).map((route) => route.id),
    ['a', 'b'],
  );
});

void test('in catalog mode a request that names no model is refused with the served names, not sent to the first one', () => {
  const routes = catalogModelRoutes([announced('a'), announced('b')], 100);
  assert.equal(namesNoModel({ messages: [] }), true);
  assert.equal(namesNoModel({ model: 'b', messages: [] }), false);
  assert.equal(unknownModelError(routes).code, FREE_BUYER_CODES.MODEL);
});

void test('catalog routes are opt-in: they need discovery, cannot be combined with a configured model list, and need a free buyer', async (t) => {
  const host = await selectionFixture();
  t.after(host.wire.close);
  const free = await selectionFixture(true);
  t.after(free.wire.close);
  const discovery = { baseUrl: 'https://index.example' };
  assert.throws(
    () => parseBuyerSelectionConfig({ ...host.config, catalogModels: true }),
    BuyerSelectionError,
  );
  assert.throws(
    () =>
      parseBuyerSelectionConfig({
        ...free.config,
        catalogModels: true,
        discovery,
        models: [
          {
            id: 'qwen3-0.6b',
            aliases: [],
            selection: host.config.request.selection,
            maxTokens: 100,
          },
        ],
      }),
    BuyerSelectionError,
  );
  assert.throws(
    () =>
      parseBuyerSelectionConfig({
        ...host.config,
        catalogModels: true,
        discovery,
      }),
    BuyerSelectionError,
  );
  const config = parseBuyerSelectionConfig({
    ...free.config,
    catalogModels: true,
    discovery,
  });
  assert.equal(config.catalogModels, true);
});
