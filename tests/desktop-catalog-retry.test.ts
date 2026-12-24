import assert from 'node:assert/strict';
import { test } from 'node:test';

import { NETWORK_CATALOG } from '@gyblos/node/catalog-model';

import { devnetCatalogSession } from './support/desktop-network';
import {
  DISCOVERY_NOW,
  jsonResponse,
  pricedSeller,
  sellersBody,
} from './support/discovery-fixture';

const LISTED_MODEL = 'qwen3:0.6b';

void test('a failed refresh retries soon, so listings that still have time left stay visible', async () => {
  const listed = await pricedSeller(LISTED_MODEL, '0');
  const reissued = await pricedSeller(
    LISTED_MODEL,
    '0',
    DISCOVERY_NOW + 40_000,
  );
  const expiresAt = Math.min(
    listed.signed.catalog.record.expiresAt,
    listed.signed.presence.record.expiresAt,
  );
  const start = expiresAt - 40_000;
  const outage = { from: start + 30_000, until: start + 34_000 };
  let clock = start;
  const session = devnetCatalogSession(
    async (url) => {
      if (!new URL(url).pathname.endsWith('/models'))
        return jsonResponse(
          200,
          sellersBody([(clock >= outage.from ? reissued : listed).signed]),
        );
      if (clock >= outage.from && clock < outage.until)
        return jsonResponse(503, { error: 'unavailable' });
      return jsonResponse(200, {
        models: [{ id: LISTED_MODEL, sellers: 1 }],
        generatedAt: clock,
      });
    },
    () => clock,
    new AbortController().signal,
  );
  for (let elapsed = 0; elapsed <= 45_000; elapsed += 1_000) {
    clock = start + elapsed;
    await session.browse();
  }
  assert.ok(session.summary().models.length > 0);
});

void test('a down index is retried at most once per retry interval and listings still expire on time', async () => {
  const listed = await pricedSeller(LISTED_MODEL, '0');
  const expiresAt = Math.min(
    listed.signed.catalog.record.expiresAt,
    listed.signed.presence.record.expiresAt,
  );
  const start = expiresAt - 40_000;
  let clock = start - NETWORK_CATALOG.OPENING_READ_MS;
  let up = true;
  let modelCalls = 0;
  const session = devnetCatalogSession(
    async (url) => {
      if (!new URL(url).pathname.endsWith('/models'))
        return jsonResponse(200, sellersBody([listed.signed]));
      modelCalls += 1;
      return up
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
  clock = start;
  await session.browse();
  up = false;
  modelCalls = 0;
  for (let elapsed = 1_000; elapsed <= 90_000; elapsed += 1_000) {
    clock = start + elapsed;
    await session.browse();
    if (elapsed === 35_000) assert.equal(session.summary().models.length, 1);
    if (elapsed === 41_000) assert.equal(session.summary().models.length, 0);
  }
  assert.ok(modelCalls <= 13);
});
