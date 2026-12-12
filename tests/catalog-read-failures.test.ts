import assert from 'node:assert/strict';
import test from 'node:test';

import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { CATALOG_STATE } from '@gyblos/node/catalog-model';
import { browseAnnouncements } from '@gyblos/node/catalog-reader';

import { pricedSeller } from './support/catalog-routes-fixtures';
import {
  DISCOVERY_BASE,
  DISCOVERY_NOW,
  jsonResponse,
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
