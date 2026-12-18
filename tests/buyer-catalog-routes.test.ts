import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createCatalogRoutes,
  routedSettings,
} from '@gyblos/buyer/catalog-routes';
import {
  BUYER_CATALOG_DIAGNOSTICS,
  CATALOG_ROUTES,
  FREE_BUYER_CODES,
} from '@gyblos/buyer/constants';
import {
  namesNoModel,
  requestedModel,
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
  type NetworkCatalog,
} from '@gyblos/node/catalog-model';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

import { selectionFixture } from './support/buyer-selection';
import {
  announced,
  catalog,
  routesFor,
  within,
} from './support/catalog-routes-fixtures';

void test('each free catalog model is a route named after it, with its variant and quantization; paid rows are not routes', async () => {
  const routes = await routesFor(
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
      id: 'llama-3.3-70b:instruct',
      aliases: [],
      selection: {
        modelId: 'llama-3.3-70b',
        variant: 'instruct',
        quantization: null,
      },
      maxTokens: 512,
      offers: { free: true, paid: false },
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
      offers: { free: true, paid: false },
    },
    {
      id: 'qwen3-0.6b',
      aliases: [],
      selection: { modelId: 'qwen3-0.6b', variant: null, quantization: null },
      maxTokens: 512,
      offers: { free: true, paid: false },
    },
  ]);
});

void test('a bare model id names the one served variant that carries it, and is not listed', async () => {
  const routes = await routesFor(
    [
      announced('qwen3-0.6b', { quantization: 'Q4_K_M' }),
      announced('llama-3.3-70b', { quantization: 'Q4_K_M' }),
      announced('llama-3.3-70b', { quantization: 'Q8_0' }),
    ],
    512,
  );
  assert.deepEqual(
    routes.map((route) => [route.id, route.aliases]),
    [
      ['llama-3.3-70b@Q4_K_M', []],
      ['llama-3.3-70b@Q8_0', []],
      ['qwen3-0.6b@Q4_K_M', ['qwen3-0.6b']],
    ],
  );
});

void test('a bare model id is no alias when another selection produces the same name', async () => {
  const routes = await routesFor(
    [
      announced('llama3:8b'),
      announced('llama3', { variant: '8b' }),
      announced('llama3:8b', { quantization: 'Q4' }),
    ],
    512,
  );
  assert.deepEqual(
    routes.map((route) => [route.id, route.aliases]),
    [['llama3:8b@Q4', []]],
  );
});

void test('a second quantization of the same model blocks the bare alias even when only paid', async () => {
  const routes = await routesFor(
    [
      announced('qwen3-0.6b', { quantization: 'Q4_K_M' }),
      announced('qwen3-0.6b', {
        quantization: 'Q8_0',
        free: false,
        inputAtomicPerMtok: '5',
        outputAtomicPerMtok: '7',
        offerId: 'offer',
        sellerFingerprint: 'abcd…wxyz',
      }),
    ],
    512,
  );
  assert.deepEqual(
    routes.map((route) => [route.id, route.aliases]),
    [['qwen3-0.6b@Q4_K_M', []]],
  );
});

void test('a spelled name answers the route whose bare alias it is, as the spelling rule always did', async () => {
  const routes = await routesFor([announced('m', { quantization: 'Q4' })], 512);
  assert.equal(requestedModel(routes, { model: 'vendor/m' }).route.id, 'm@Q4');
});

void test('a catalog name the buyer cannot send as `model` is left out instead of failing the whole list', async () => {
  const routes = await routesFor(
    [announced('bad name with spaces'), announced('ok-model')],
    100,
  );
  assert.deepEqual(
    routes.map((route) => route.id),
    ['ok-model'],
  );
});

void test('the same selection announced by several sellers is one route', async () => {
  const routes = await routesFor([announced('a'), announced('a')], 100);
  assert.deepEqual(
    routes.map((route) => route.id),
    ['a'],
  );
});

void test('a name that two different selections produce is left out, so no request reaches an unintended model', async () => {
  const routes = await routesFor(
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
  assert.equal(
    records[0]?.code,
    BUYER_CATALOG_DIAGNOSTICS.codes.REFRESH_FAILED,
  );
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

void test('in catalog mode a request that names no model is refused with the served names, not sent to the first one', async () => {
  const routes = await routesFor([announced('a'), announced('b')], 100);
  assert.equal(namesNoModel({ messages: [] }), true);
  assert.equal(namesNoModel({ model: 'b', messages: [] }), false);
  assert.equal(unknownModelError(routes).code, FREE_BUYER_CODES.MODEL);
});

void test('catalog_models needs discovery and may be combined with a configured model list', async (t) => {
  const host = await selectionFixture();
  t.after(host.wire.close);
  const free = await selectionFixture(true);
  t.after(free.wire.close);
  const discovery = { baseUrl: 'https://index.example' };
  assert.throws(
    () => parseBuyerSelectionConfig({ ...host.config, catalogModels: true }),
    BuyerSelectionError,
  );
  const config = parseBuyerSelectionConfig({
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
  });
  assert.equal(config.catalogModels, true);
  assert.deepEqual(
    config.models?.map((model) => model.id),
    ['qwen3-0.6b'],
  );
});
