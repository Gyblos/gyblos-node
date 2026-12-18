import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createCatalogRoutes,
  mergeConfiguredRoutes,
  routedSettings,
} from '@gyblos/buyer/catalog-routes';
import { CATALOG_ROUTES, FREE_BUYER_CODES } from '@gyblos/buyer/constants';
import {
  findModelRoute,
  requestedModel,
  type ModelRoute,
} from '@gyblos/buyer/model-routes';

import {
  announced,
  catalog,
  routesFor,
} from './support/catalog-routes-fixtures';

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

void test('a variant of the same model under another name blocks the bare alias', async () => {
  const routes = await routesFor(
    [
      announced('llama3', { variant: 'think' }),
      announced('llama3', { quantization: 'Q4' }),
    ],
    512,
  );
  assert.deepEqual(
    routes.map((route) => [route.id, route.aliases]),
    [
      ['llama3:think', []],
      ['llama3@Q4', []],
    ],
  );
});

void test('a kept route loses its bare alias when a fresh variant of the same model contradicts it', async () => {
  let clock = 0;
  let calls = 0;
  const routes = createCatalogRoutes({
    read: async (
      _signal?: AbortSignal,
      onReadFailure?: (model: string) => void,
    ) => {
      calls += 1;
      if (calls === 1)
        return catalog([announced('qwen3-0.6b', { quantization: 'Q4_K_M' })]);
      onReadFailure?.('qwen3-0.6b');
      return catalog([announced('qwen3-0.6b', { quantization: 'Q8_0' })]);
    },
    now: () => clock,
    maxTokens: 64,
  });
  assert.deepEqual(
    (await routes.routes()).map((route) => [route.id, route.aliases]),
    [['qwen3-0.6b@Q4_K_M', ['qwen3-0.6b']]],
  );
  clock += CATALOG_ROUTES.refreshMs;
  assert.deepEqual(
    (await routes.routes()).map((route) => [route.id, route.aliases]),
    [
      ['qwen3-0.6b@Q4_K_M', []],
      ['qwen3-0.6b@Q8_0', []],
    ],
  );
});

void test('a configured alias is not answered by another model when the configured route is hidden', async () => {
  const carriers = await routesFor(
    [
      announced('x', {
        quantization: 'Q8',
        free: false,
        inputAtomicPerMtok: '5',
        outputAtomicPerMtok: '7',
        offerId: 'offer',
        sellerFingerprint: 'abcd…wxyz',
      }),
      announced('b', { quantization: 'Q4' }),
    ],
    512,
    true,
  );
  const configured: ModelRoute[] = [
    {
      id: 'x',
      aliases: ['b'],
      selection: { modelId: 'x-model', variant: null, quantization: null },
      maxTokens: 512,
    },
  ];
  const served = async (freeOnlyCaller: boolean, paidAuto: boolean) =>
    (
      await routedSettings({
        models: configured,
        catalogRoutes: {
          routes: async () => mergeConfiguredRoutes(carriers, configured),
        },
        freeOnlyCaller,
        routeVisible: (route) =>
          !route.offers || route.offers.free || (!freeOnlyCaller && paidAuto),
      })
    ).models ?? [];
  assert.equal(findModelRoute(await served(true, false), 'b'), undefined);
  assert.equal(findModelRoute(await served(false, false), 'b'), undefined);
  assert.equal(findModelRoute(await served(false, true), 'b')?.id, 'x');
});

void test('a bare alias does not depend on the read before: a failed read keeps the hidden variant in view', async () => {
  let clock = 0;
  let calls = 0;
  const hidden = announced('qwen3-0.6b', {
    quantization: 'Q8_0',
    free: false,
    inputAtomicPerMtok: '5',
    outputAtomicPerMtok: '7',
    offerId: 'offer',
    sellerFingerprint: 'abcd…wxyz',
  });
  const full = [announced('qwen3-0.6b', { quantization: 'Q4_K_M' }), hidden];
  const routes = createCatalogRoutes({
    read: async (
      _signal?: AbortSignal,
      onReadFailure?: (model: string) => void,
    ) => {
      calls += 1;
      if (calls === 2) {
        onReadFailure?.('qwen3-0.6b');
        return catalog([announced('alpha')]);
      }
      return catalog(full);
    },
    now: () => clock,
    maxTokens: 64,
  });
  await routes.routes();
  clock += CATALOG_ROUTES.refreshMs;
  assert.deepEqual(
    (await routes.routes()).map((route) => [route.id, route.aliases]),
    [
      ['alpha', []],
      ['qwen3-0.6b@Q4_K_M', []],
    ],
  );
});

void test('a configured name answers to a paid-only catalog variant and is hidden from a free key', async () => {
  const carriers = await routesFor(
    [
      announced('m', {
        quantization: 'Q4',
        free: false,
        inputAtomicPerMtok: '5',
        outputAtomicPerMtok: '7',
        offerId: 'offer',
        sellerFingerprint: 'abcd…wxyz',
      }),
    ],
    512,
    true,
  );
  const configured: ModelRoute[] = [
    {
      id: 'm',
      aliases: [],
      selection: { modelId: 'm', variant: null, quantization: null },
      maxTokens: 512,
    },
  ];
  await assert.rejects(
    routedSettings({
      models: configured,
      catalogRoutes: {
        routes: async () => mergeConfiguredRoutes(carriers, configured),
      },
      freeOnlyCaller: true,
    }),
    { code: FREE_BUYER_CODES.MODEL },
  );
});
