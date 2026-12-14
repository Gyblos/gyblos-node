import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CATALOG_STATE, NETWORK_CATALOG } from '@gyblos/node/catalog-model';

import { devnetCatalogSession } from './support/desktop-network';
import {
  DISCOVERY_NOW,
  jsonResponse,
  pricedSeller,
  sellersBody,
} from './support/discovery-fixture';

const LISTED_MODEL = 'qwen3:0.6b';
const REFRESH_CLOCK = DISCOVERY_NOW + NETWORK_CATALOG.REFRESH_MS + 1_000;

void test('a failed browse refresh keeps the last listed models and their offers until signed expiry', async () => {
  const free = await pricedSeller(LISTED_MODEL, '0');
  const paid = await pricedSeller(LISTED_MODEL, '52000');
  let clock = DISCOVERY_NOW;
  let indexUp = true;
  const session = devnetCatalogSession(
    async (url) => {
      if (!new URL(url).pathname.endsWith('/models'))
        return jsonResponse(200, sellersBody([free.signed, paid.signed]));
      return indexUp
        ? jsonResponse(200, {
            models: [{ id: LISTED_MODEL, sellers: 2 }],
            generatedAt: clock,
          })
        : jsonResponse(503, { error: 'unavailable' });
    },
    () => clock,
    new AbortController().signal,
  );
  await session.browse();
  const known = session.summary();
  assert.equal(known.state, CATALOG_STATE.READY);
  const offerId = known.models.find((item) => item.offerId)?.offerId;
  assert.ok(offerId);
  clock = REFRESH_CLOCK;
  indexUp = false;
  const after = await session.browse();
  assert.equal(after.state, CATALOG_STATE.READY);
  assert.deepEqual(after.models, known.models);
  assert.equal(
    session.resolve(offerId)?.nodeId,
    paid.signed.catalog.record.nodeId,
  );
  clock = Math.max(...known.models.map((item) => item.expiresAt));
  assert.equal(session.summary().state, CATALOG_STATE.STALE);
  assert.deepEqual(session.summary().models, []);
});

void test('an empty browse refresh keeps the last listed models until their signed expiry', async () => {
  const free = await pricedSeller(LISTED_MODEL, '0');
  let clock = DISCOVERY_NOW;
  let listed = true;
  const session = devnetCatalogSession(
    async (url) => {
      if (!new URL(url).pathname.endsWith('/models'))
        return jsonResponse(200, sellersBody([free.signed]));
      return jsonResponse(200, {
        models: listed ? [{ id: LISTED_MODEL, sellers: 1 }] : [],
        generatedAt: clock,
      });
    },
    () => clock,
    new AbortController().signal,
  );
  await session.browse();
  const known = session.summary();
  assert.equal(known.state, CATALOG_STATE.READY);
  clock = REFRESH_CLOCK;
  listed = false;
  const after = await session.browse();
  assert.equal(after.state, CATALOG_STATE.READY);
  assert.deepEqual(after.models, known.models);
});

void test('a browse refresh in progress keeps the listed models visible and swaps only when its result arrives', async () => {
  const free = await pricedSeller(LISTED_MODEL, '0');
  const next = await pricedSeller('qwen3:1.7b', '0');
  let clock = DISCOVERY_NOW;
  let names = [LISTED_MODEL];
  let gate: Promise<void> = Promise.resolve();
  const session = devnetCatalogSession(
    async (url) => {
      const target = new URL(url);
      if (target.pathname.endsWith('/models')) {
        await gate;
        return jsonResponse(200, {
          models: names.map((id) => ({ id, sellers: 1 })),
          generatedAt: clock,
        });
      }
      const seller =
        target.searchParams.get('model') === LISTED_MODEL ? free : next;
      return jsonResponse(200, sellersBody([seller.signed]));
    },
    () => clock,
    new AbortController().signal,
  );
  await session.browse();
  const known = session.summary();
  assert.equal(known.state, CATALOG_STATE.READY);
  clock = REFRESH_CLOCK;
  names = ['qwen3:1.7b'];
  let release: () => void = () => {};
  gate = new Promise<void>((resolve) => {
    release = () => resolve();
  });
  const refreshing = session.browse();
  assert.deepEqual(session.summary().models, known.models);
  release();
  const swapped = await refreshing;
  assert.equal(swapped.models[0]?.modelId, 'qwen3:1.7b');
  assert.equal(session.summary().models[0]?.modelId, 'qwen3:1.7b');
});

void test('a first browse that fails still reports an error, so the first load shows the existing loading state', async () => {
  let clock = DISCOVERY_NOW;
  const session = devnetCatalogSession(
    async () => jsonResponse(503, { error: 'unavailable' }),
    () => clock,
    new AbortController().signal,
  );
  assert.equal(session.summary().state, CATALOG_STATE.IDLE);
  const failed = await session.browse();
  assert.equal(failed.state, CATALOG_STATE.ERROR);
  assert.deepEqual(failed.models, []);
  clock += 1;
  assert.equal(session.summary().state, CATALOG_STATE.ERROR);
});
