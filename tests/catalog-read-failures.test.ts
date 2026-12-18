import assert from 'node:assert/strict';
import test from 'node:test';

import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { CATALOG_STATE } from '@gyblos/node/catalog-model';
import { browseAnnouncements } from '@gyblos/node/catalog-reader';

import { batchDeferred } from './support/batch-deferred';
import {
  DISCOVERY_BASE,
  DISCOVERY_NOW,
  jsonResponse,
  pricedSeller,
  sellersBody,
} from './support/discovery-fixture';

void test('a model whose seller page fails is reported to the reader, and the other models still load', async () => {
  const alpha = await pricedSeller('alpha:1b');
  const failed: string[] = [];
  const catalog = await browseAnnouncements(
    async (url) => {
      if (new URL(url).pathname.endsWith('/models'))
        return jsonResponse(200, {
          models: [
            { id: 'alpha:1b', sellers: 1 },
            { id: 'beta:2b', sellers: 1 },
          ],
          generatedAt: DISCOVERY_NOW,
        });
      if (String(url).includes('beta')) throw new TypeError('network down');
      return jsonResponse(200, sellersBody([alpha.signed]));
    },
    () => DISCOVERY_NOW,
    new AbortController().signal,
    new Map(),
    SOLANA_NETWORKS.DEVNET,
    undefined,
    {
      baseUrl: DISCOVERY_BASE,
      onReadFailure: (model) => {
        failed.push(model);
      },
    },
  );
  assert.deepEqual(failed, ['beta:2b']);
  assert.equal(catalog.state, CATALOG_STATE.READY);
  assert.deepEqual(
    catalog.models.map((model) => model.modelId),
    ['alpha:1b'],
  );
});

void test('a slow first model leaves the other catalog readers free to advance', async () => {
  const ids = ['alpha', 'beta', 'gamma', 'omega', 'sigma'];
  const first = await pricedSeller(ids[0]!);
  const last = await pricedSeller(ids[4]!);
  const held = batchDeferred<void>();
  const started = batchDeferred<void>();
  let active = 0;
  let peak = 0;
  let reads = 0;
  const pending = browseAnnouncements(
    async (url) => {
      if (new URL(url).pathname.endsWith('/models'))
        return jsonResponse(200, {
          models: ids.map((id) => ({ id, sellers: 1 })),
          generatedAt: DISCOVERY_NOW,
        });
      peak = Math.max(peak, ++active);
      if (++reads === 4) started.resolve();
      const slow = String(url).includes('alpha');
      if (slow) await held.promise;
      else await Promise.resolve();
      active--;
      const rows = slow
        ? [first.signed]
        : String(url).includes('sigma')
          ? [last.signed]
          : [];
      return jsonResponse(200, sellersBody(rows));
    },
    () => DISCOVERY_NOW,
    new AbortController().signal,
    new Map(),
    SOLANA_NETWORKS.DEVNET,
    undefined,
    { baseUrl: DISCOVERY_BASE },
  );
  await Promise.race([started.promise, pending]);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const beforeRelease = reads;
  held.resolve();
  const catalog = await pending;
  assert.equal(beforeRelease, ids.length);
  assert.equal(peak, 4);
  assert.deepEqual(
    catalog.models.map((row) => row.modelId),
    ['alpha', 'sigma'],
  );
});
