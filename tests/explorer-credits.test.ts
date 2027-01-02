import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import { NETWORKS } from '@gyblos/explorer/config';
import { PAGES } from '@gyblos/explorer/constants';
import { readIndex } from '@gyblos/explorer/discovery';
import { snapshotOf } from '@gyblos/explorer/discovery-snapshot';
import { offersByModel } from '@gyblos/explorer/offers';
import {
  categoryHref,
  creditsHref,
  queryHref,
  readQuery,
  sellerFilterHref,
} from '@gyblos/explorer/paging';
import { sellerPolicyProof } from '@gyblos/protocol/seller-policy';

import { indexNode } from './support/discovery-index-fixture';
import { fakeIndex } from './support/explorer-discovery';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

async function listing(accepts: readonly boolean[]) {
  const node = indexNode();
  const catalog = await node.catalog(1, {
    models: accepts.map((_, index) => `m${index}`),
  });
  const policy = await sellerPolicyProof(
    catalog,
    {
      maxConcurrentRequests: 1,
      offers: accepts.map((acceptsGyblosCredits) => ({
        maxConcurrentRequests: 1,
        acceptsGyblosCredits,
      })),
    },
    node.signer,
  );
  assert.ok(policy);
  return { nodeId: node.nodeId, catalog, policy };
}

void test('each offer carries what its seller signed about credits, and no valid declaration is unknown', async () => {
  const signed = await listing([true, false]);
  const silent = await listing([true]);
  const forged = await listing([true]);
  const { requests } = fakeIndex({
    models: { m0: [signed.nodeId, silent.nodeId, forged.nodeId, 'plain'] },
    listings: {
      [signed.nodeId]: signed,
      [silent.nodeId]: { catalog: silent.catalog },
      [forged.nodeId]: { catalog: forged.catalog, policy: silent.policy },
    },
  });
  const { stored, problems } = await readIndex(null, () => 1, NETWORKS.devnet);
  assert.deepEqual(problems, []);
  const { sellers } = snapshotOf(stored, 1);
  const credits = Object.fromEntries(
    sellers.map((seller) => [
      seller.nodeId,
      seller.models.map((model) => model.acceptsCredits),
    ]),
  );
  assert.deepEqual(credits, {
    [signed.nodeId]: [true, false],
    [silent.nodeId]: [undefined],
    [forged.nodeId]: [undefined],
    plain: [undefined],
  });
  assert.deepEqual(
    [...offersByModel(sellers).values()].map((model) => [
      model.modelId,
      model.credits,
    ]),
    [
      ['m0', 1],
      ['m1', 0],
      ['m0', 0],
    ],
  );
  assert.ok(
    requests
      .filter((path) => path.includes('/sellers'))
      .every((path) => new URLSearchParams(path.split('?')[1]).has('policy')),
  );
});

void test('credits=1 filters models and sellers, and survives the other controls', () => {
  const models = readQuery({ credits: '1' }, PAGES.models);
  assert.equal(models.credits, true);
  assert.equal(queryHref(models), '/models?credits=1');
  assert.equal(
    categoryHref('credits=1&modelsPage=2', 'coding'),
    '/models?category=coding&credits=1',
  );
  assert.equal(
    creditsHref('category=coding&modelsPage=2', true),
    '/models?category=coding&credits=1',
  );
  assert.equal(creditsHref('credits=1&range=7', false), '/models?range=7');
  assert.equal(readQuery({ credits: 'yes' }, PAGES.models).credits, undefined);
  assert.equal(readQuery({ credits: '1' }, PAGES.stats).credits, undefined);
});

void test('the sellers list filters by one of verified, free or credits', () => {
  assert.equal(
    sellerFilterHref('free=1&sellersPage=2', 'credits'),
    '/sellers?credits=1',
  );
  assert.equal(sellerFilterHref('credits=1', 'free'), '/sellers?free=1');
  const all = readQuery({ verified: '1', credits: '1' }, PAGES.sellers);
  assert.deepEqual([all.verified, all.credits], [true, undefined]);
});
