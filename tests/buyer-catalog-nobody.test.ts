import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createCatalogRoutes,
  routedSettings,
  type CatalogRoutes,
} from '@gyblos/buyer/catalog-routes';
import { FREE_BUYER_CODES } from '@gyblos/buyer/constants';
import { FreeBuyerError } from '@gyblos/buyer/free-chat';
import { servedCatalog } from '@gyblos/buyer/known-routes';
import {
  answeredSellers,
  type KnownAnswer,
  type KnownAnswers,
} from '@gyblos/buyer/known-sellers';
import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { CATALOG_STATE, type NetworkCatalog } from '@gyblos/node/catalog-model';
import { PUBLIC_RECORD_LIMITS } from '@gyblos/protocol/constants';

import { selectionFixture } from './support/buyer-selection';
import { announced, catalog } from './support/catalog-routes-fixtures';
import {
  DISCOVERY_BASE,
  DISCOVERY_NOW,
  jsonResponse,
  pricedSeller,
  sellersBody,
} from './support/discovery-fixture';

const NOBODY =
  'No seller is offering this model right now; try again later or choose another model.';
const UNKNOWN = 'model must be one of: ';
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

async function servedBy(
  t: test.TestContext,
  answer: (path: string) => Response,
  { own = false, known }: { own?: boolean; known?: KnownAnswers } = {},
) {
  t.mock.method(globalThis, 'fetch', async (url: string | URL) =>
    answer(new URL(url).pathname),
  );
  const host = await selectionFixture();
  t.after(host.wire.close);
  const config = parseBuyerSelectionConfig({
    ...host.config,
    catalogModels: true,
    discovery: { baseUrl: DISCOVERY_BASE },
  });
  const { catalogRoutes }: { catalogRoutes?: CatalogRoutes } = servedCatalog(
    { ...config, sellers: own ? config.sellers : [] },
    undefined,
    known,
  );
  assert.ok(catalogRoutes);
  return catalogRoutes;
}
const noNames = () =>
  jsonResponse(200, { models: [], generatedAt: DISCOVERY_NOW });

void test('the list that the buyer serves says the same, unless its last read failed', async (t) => {
  let status = 200;
  const nobody = await servedBy(t, () =>
    status === 200 ? noNames() : jsonResponse(status, {}),
  );
  assert.equal((await refusal(nobody))[2], NOBODY);
  status = 500;
  t.mock.method(Date, 'now', () => performance.timeOrigin + 60 * 60_000);
  assert.equal((await refusal(nobody))[2], UNKNOWN);
});

void test('a listed seller that this buyer cannot use, here because its clock is fast, is still a seller', async (t) => {
  const { signed } = await pricedSeller('m', '5');
  let clock = DISCOVERY_NOW;
  t.mock.method(Date, 'now', () => clock);
  const answer = (path: string) =>
    path.endsWith('/models')
      ? jsonResponse(200, {
          models: [{ id: 'm', sellers: 1 }],
          generatedAt: DISCOVERY_NOW,
        })
      : jsonResponse(200, sellersBody([signed]));
  assert.equal((await (await servedBy(t, answer)).routes()).length, 1);
  clock += 61_000;
  assert.equal((await refusal(await servedBy(t, answer)))[2], UNKNOWN);
});

void test('a seller of the buyer itself is a seller, also when nobody is listed', async (t) => {
  const own = await servedBy(t, noNames, { own: true });
  assert.equal((await refusal(own))[2], UNKNOWN);
});

void test('a seller that answered a moment ago is a seller, also when its channel cannot be read', async (t) => {
  let now = 0;
  let usable = async () => ['seller'];
  const { known, recording } = answeredSellers(
    () => usable(),
    () => now,
  );
  const selection = { modelId: 'm', variant: null, quantization: null };
  await recording({
    execute: async (_quote: { offer: Omit<KnownAnswer, 'answeredAt'> }) => {},
  }).execute({ offer: { owner: 'owner', nodeId: 'seller', selection } });
  const catalogRoutes = await servedBy(t, noNames, { known });
  assert.equal((await catalogRoutes.routes()).length, 1);
  usable = async () => {
    throw new Error('synthetic read failure');
  };
  assert.equal((await refusal(catalogRoutes))[2], UNKNOWN);
  now = PUBLIC_RECORD_LIMITS.presenceLifetimeMs;
  assert.equal((await refusal(catalogRoutes))[2], NOBODY);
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
      UNKNOWN,
    ]);
});
