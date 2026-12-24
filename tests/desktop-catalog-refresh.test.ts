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
const LOOKED_MODEL = 'qwen3:1.7b';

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
  clock = Math.max(...known.models.map((item) => item.expiresAt));
  assert.equal(session.summary().state, CATALOG_STATE.STALE);
  assert.deepEqual(session.summary().models, []);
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

void test('a first browse that fails still reports an error', async () => {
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

void test('sellers are not reported as listed while the listings come from a failed refresh', async () => {
  const free = await pricedSeller(LISTED_MODEL, '0');
  let clock = DISCOVERY_NOW;
  let indexUp = true;
  const session = devnetCatalogSession(
    async (url) => {
      if (!new URL(url).pathname.endsWith('/models'))
        return jsonResponse(200, sellersBody([free.signed]));
      return indexUp
        ? jsonResponse(200, {
            models: [{ id: LISTED_MODEL, sellers: 1 }],
            generatedAt: clock,
          })
        : jsonResponse(503, { error: 'unavailable' });
    },
    () => clock,
    new AbortController().signal,
  );
  await session.browse();
  clock += NETWORK_CATALOG.REFRESH_MS;
  assert.equal((await session.sellers())?.size, 1);
  clock += NETWORK_CATALOG.REFRESH_MS;
  indexUp = false;
  assert.equal(await session.sellers(), null);
});

void test('a failed browse does not keep the listings of a model lookup on the same session', async () => {
  const free = await pricedSeller(LISTED_MODEL, '0');
  const session = devnetCatalogSession(
    async (url) => {
      if (new URL(url).pathname.endsWith('/models'))
        return jsonResponse(503, { error: 'unavailable' });
      return jsonResponse(200, sellersBody([free.signed]));
    },
    () => DISCOVERY_NOW,
    new AbortController().signal,
  );
  const looked = await session.lookup(LISTED_MODEL);
  assert.equal(looked.state, CATALOG_STATE.READY);
  const failed = await session.browse();
  assert.equal(failed.state, CATALOG_STATE.ERROR);
  assert.deepEqual(failed.models, []);
});

void test('a failed browse refresh that keeps listings emits one content-free diagnostic even if the sink fails', async () => {
  const free = await pricedSeller(LISTED_MODEL, '0');
  const canary = 'synthetic private endpoint';
  const records: { code: string; phase: string; text: string }[] = [];
  let clock = DISCOVERY_NOW;
  let indexUp = true;
  const session = devnetCatalogSession(
    async (url) => {
      if (!new URL(url).pathname.endsWith('/models'))
        return jsonResponse(200, sellersBody([free.signed]));
      if (!indexUp) throw new Error(canary);
      return jsonResponse(200, {
        models: [{ id: LISTED_MODEL, sellers: 1 }],
        generatedAt: clock,
      });
    },
    () => clock,
    new AbortController().signal,
    (record) => {
      records.push({
        code: record.code,
        phase: record.phase,
        text: JSON.stringify(record),
      });
      throw new Error(canary);
    },
  );
  await session.browse();
  const known = session.summary();
  clock = REFRESH_CLOCK;
  indexUp = false;
  const after = await session.browse();
  assert.equal(after.state, CATALOG_STATE.READY);
  assert.deepEqual(after.models, known.models);
  assert.equal(records.length, 1);
  assert.equal(records[0]?.code, 'CATALOG_REFRESH_FAILED');
  assert.equal(records[0]?.phase, 'refresh');
  assert.ok(
    !records[0]?.text.includes(canary) &&
      !records[0]?.text.includes(LISTED_MODEL),
  );
});

void test('a model lookup in flight does not empty the browse list', async () => {
  const free = await pricedSeller(LISTED_MODEL, '0');
  const looked = await pricedSeller(LOOKED_MODEL, '0');
  let clock = DISCOVERY_NOW;
  let gate: Promise<void> = Promise.resolve();
  const session = devnetCatalogSession(
    async (url) => {
      const target = new URL(url);
      if (target.pathname.endsWith('/models'))
        return jsonResponse(200, {
          models: [{ id: LISTED_MODEL, sellers: 1 }],
          generatedAt: clock,
        });
      if (target.searchParams.get('model') === LISTED_MODEL)
        return jsonResponse(200, sellersBody([free.signed]));
      await gate;
      return jsonResponse(200, sellersBody([looked.signed]));
    },
    () => clock,
    new AbortController().signal,
  );
  await session.browse();
  const known = session.summary();
  assert.equal(known.state, CATALOG_STATE.READY);
  let release: () => void = () => {};
  gate = new Promise<void>((resolve) => {
    release = () => resolve();
  });
  const pending = session.lookup(LOOKED_MODEL);
  assert.deepEqual(session.summary().models, known.models);
  assert.deepEqual((await session.browse()).models, known.models);
  release();
  assert.equal((await pending).query, LOOKED_MODEL);
});

void test('a finished model lookup does not replace the browse list', async () => {
  const free = await pricedSeller(LISTED_MODEL, '0');
  const looked = await pricedSeller(LOOKED_MODEL, '0');
  const session = devnetCatalogSession(
    async (url) => {
      const target = new URL(url);
      if (target.pathname.endsWith('/models'))
        return jsonResponse(200, {
          models: [{ id: LISTED_MODEL, sellers: 1 }],
          generatedAt: DISCOVERY_NOW,
        });
      return jsonResponse(
        200,
        sellersBody([
          target.searchParams.get('model') === LISTED_MODEL
            ? free.signed
            : looked.signed,
        ]),
      );
    },
    () => DISCOVERY_NOW,
    new AbortController().signal,
  );
  await session.browse();
  const known = session.summary();
  const found = await session.lookup(LOOKED_MODEL);
  assert.equal(found.models[0]?.modelId, LOOKED_MODEL);
  assert.deepEqual(session.summary().models, known.models);
  assert.deepEqual((await session.browse()).models, known.models);
});

void test('a failed browse after a model lookup keeps the browse listings', async () => {
  const free = await pricedSeller(LISTED_MODEL, '0');
  const looked = await pricedSeller(LOOKED_MODEL, '0');
  let clock = DISCOVERY_NOW;
  let indexUp = true;
  const session = devnetCatalogSession(
    async (url) => {
      const target = new URL(url);
      if (target.pathname.endsWith('/models'))
        return indexUp
          ? jsonResponse(200, {
              models: [{ id: LISTED_MODEL, sellers: 1 }],
              generatedAt: clock,
            })
          : jsonResponse(503, { error: 'unavailable' });
      return jsonResponse(
        200,
        sellersBody([
          target.searchParams.get('model') === LISTED_MODEL
            ? free.signed
            : looked.signed,
        ]),
      );
    },
    () => clock,
    new AbortController().signal,
  );
  await session.browse();
  const known = session.summary();
  await session.lookup(LOOKED_MODEL);
  clock = REFRESH_CLOCK;
  indexUp = false;
  const after = await session.browse();
  assert.equal(after.state, CATALOG_STATE.READY);
  assert.deepEqual(after.models, known.models);
});

void test('a failed browse refresh with no listings to keep still emits one content-free diagnostic even if the sink fails', async () => {
  const canary = 'synthetic private endpoint';
  const records: { code: string; phase: string; text: string }[] = [];
  const session = devnetCatalogSession(
    async () => jsonResponse(503, { error: 'unavailable' }),
    () => DISCOVERY_NOW,
    new AbortController().signal,
    (record) => {
      records.push({
        code: record.code,
        phase: record.phase,
        text: JSON.stringify(record),
      });
      throw new Error(canary);
    },
  );
  const failed = await session.browse();
  assert.equal(failed.state, CATALOG_STATE.ERROR);
  assert.deepEqual(failed.models, []);
  assert.equal(records.length, 1);
  assert.equal(records[0]?.code, 'CATALOG_REFRESH_FAILED');
  assert.equal(records[0]?.phase, 'refresh');
  assert.ok(!records[0]?.text.includes(canary));
});
