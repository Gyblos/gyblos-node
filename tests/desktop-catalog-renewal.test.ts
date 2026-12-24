import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEVNET, DEVNET_USDC } from '@gyblos/config';
import { DISCOVERY_INDEX_URLS } from '@gyblos/config/discovery';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { publishRecord } from '@gyblos/discovery-http';
import { createDiscoveryIndex } from '@gyblos/discovery-index/app';
import { PUBLISH_MODES } from '@gyblos/discovery-index/constants';
import { createMemoryStorage } from '@gyblos/discovery-index/storage';
import { NETWORK_CATALOG } from '@gyblos/node/catalog-model';
import { createOfferResolver } from '@gyblos/node/catalog-session';
import type { SignedPublicV2 } from '@gyblos/protocol/control-types';
import { signPublicV2 } from '@gyblos/protocol/public-v2';

import { devnetCatalogSession } from './support/desktop-network';
import { DISCOVERY_NOW, discoverySeller } from './support/discovery-fixture';
import { allLimiters } from './support/discovery-index-fixture';

const MODEL = 'synthetic-renewed-model';
const CATALOG_MS = 60_000;

async function renewingSeller() {
  const source = await discoverySeller({
    modelId: MODEL,
    presenceLifetimeMs: CATALOG_MS,
  });
  return {
    nodeId: source.catalog.nodeId,
    async records(sequence: number, issuedAt: number) {
      const catalog = {
        ...source.catalog,
        sequence,
        issuedAt,
        expiresAt: issuedAt + CATALOG_MS,
        models: source.catalog.models.map((model) => ({
          ...model,
          pricing: { ...model.pricing, network: DEVNET, asset: DEVNET_USDC },
        })),
      };
      return {
        catalog: await signPublicV2(catalog, source.signer),
        presence: await source.presenceFor(catalog, sequence + 1, issuedAt),
      };
    },
  };
}

async function listedPair(age: number) {
  let clock = DISCOVERY_NOW;
  const [chosen, other] = [await renewingSeller(), await renewingSeller()];
  const index = createDiscoveryIndex({
    storage: createMemoryStorage(),
    now: () => clock,
    limiters: allLimiters(),
    publishers: {
      mode: PUBLISH_MODES.ALLOWLIST,
      nodeIds: new Set([chosen.nodeId, other.nodeId]),
    },
    network: SOLANA_NETWORKS.DEVNET,
  });
  const reads: string[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    if (!init?.method || init.method === 'GET') reads.push(url);
    return index.request(url, init);
  };
  const stop = new AbortController();
  const publish = (record: SignedPublicV2) =>
    publishRecord({
      baseUrl: DISCOVERY_INDEX_URLS[SOLANA_NETWORKS.DEVNET],
      record,
      signal: stop.signal,
      fetch,
      timeoutMs: NETWORK_CATALOG.REQUEST_MS,
    });
  const renew = async (seller: typeof chosen, sequence: number) => {
    const { catalog, presence } = await seller.records(sequence, clock);
    await publish(catalog);
    return () => publish(presence);
  };
  await (
    await renew(chosen, 1)
  )();
  clock += age;
  await (
    await renew(other, 1)
  )();
  const session = () => devnetCatalogSession(fetch, () => clock, stop.signal);
  const browse = session();
  const resolve = createOfferResolver(browse, session());
  const ids = (await browse.browse()).models.map((row) => row.offerId ?? '');
  assert.equal(ids.length, 2);
  const rows = await Promise.all(ids.map(resolve));
  const id = ids[rows.findIndex((row) => row?.nodeId === chosen.nodeId)];
  assert.ok(id);
  return {
    browse,
    reads,
    stop,
    nodeId: chosen.nodeId,
    renew: (sequence: number) => renew(chosen, sequence),
    find: async () => (await resolve(id))?.nodeId,
    wait: (ms: number) => {
      clock += ms;
    },
  };
}

void test('a list read between a renewed catalog and its presence does not lose the chosen seller', async () => {
  const listed = await listedPair(10_000);
  try {
    listed.wait(NETWORK_CATALOG.REFRESH_MS);
    const announce = await listed.renew(3);
    assert.equal((await listed.browse.browse()).models.length, 1);
    assert.ok((await listed.browse.sellers())?.has(listed.nodeId));
    assert.equal(await listed.find(), listed.nodeId);
    await announce();
    listed.wait(NETWORK_CATALOG.REFRESH_MS - 1_000);
    assert.equal(await listed.find(), listed.nodeId);
    assert.ok((await listed.browse.sellers())?.has(listed.nodeId));
    listed.wait(1_000);
    await listed.browse.browse();
    assert.equal(await listed.find(), listed.nodeId);
  } finally {
    listed.stop.abort();
  }
});

void test('a chosen seller that renewed its catalog between two list reads is found before the next one', async () => {
  const listed = await listedPair(35_000);
  try {
    listed.wait(5_000);
    await (
      await listed.renew(3)
    )();
    listed.wait(22_000);
    assert.equal(await listed.find(), listed.nodeId);
  } finally {
    listed.stop.abort();
  }
});

void test('a chosen seller that left is looked for again every few seconds, not on every question', async () => {
  const listed = await listedPair(45_000);
  try {
    listed.wait(16_000);
    assert.equal(await listed.find(), undefined);
    const before = listed.reads.length;
    listed.wait(1_000);
    assert.equal(await listed.find(), undefined);
    assert.equal(listed.reads.length, before);
    await (
      await listed.renew(3)
    )();
    listed.wait(1_000);
    assert.equal(await listed.find(), undefined);
    listed.wait(NETWORK_CATALOG.RETRY_MS);
    assert.equal(await listed.find(), listed.nodeId);
  } finally {
    listed.stop.abort();
  }
});
