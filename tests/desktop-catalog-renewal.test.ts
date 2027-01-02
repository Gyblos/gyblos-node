import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { DEVNET, DEVNET_USDC } from '@gyblos/config';
import { DISCOVERY_INDEX_URLS } from '@gyblos/config/discovery';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { publishRecord } from '@gyblos/discovery-http';
import { createDiscoveryIndex } from '@gyblos/discovery-index/app';
import { PUBLISH_MODES } from '@gyblos/discovery-index/constants';
import { createMemoryStorage } from '@gyblos/discovery-index/storage';
import { NETWORK_CATALOG } from '@gyblos/node/catalog-model';
import { createOfferResolver } from '@gyblos/node/catalog-session';
import { PUBLIC_RECORD_KINDS } from '@gyblos/protocol/constants';
import type { SignedPublicV2 } from '@gyblos/protocol/control-types';
import { catalogDigestV2, signPublicV2 } from '@gyblos/protocol/public-v2';

import { devnetCatalogSession } from './support/desktop-network';
import { DISCOVERY_NOW, discoverySeller } from './support/discovery-fixture';
import { allLimiters } from './support/discovery-index-fixture';

const MODEL = 'synthetic-renewed-model';
const OTHER = 'synthetic-other-model';
const CATALOG_MS = 60_000;
const EDGE_CACHE_MS = 10_000;
const PUBLISH_RETRY_MS = 10_000;

async function renewingSeller(modelId = MODEL) {
  const source = await discoverySeller({
    modelId,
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
    withdrawal: async ({ record }: SignedPublicV2, sequence: number) =>
      signPublicV2(
        {
          schemaVersion: record.schemaVersion,
          owner: record.owner,
          nodeId: record.nodeId,
          kind: PUBLIC_RECORD_KINDS.WITHDRAWAL,
          sequence,
          issuedAt: record.issuedAt,
          expiresAt: record.expiresAt,
          catalogDigest: await catalogDigestV2(record),
        },
        source.signer,
      ),
  };
}

function edgeCache(now: () => number) {
  const pages = new Map<string, { page: Response; until: number }>();
  return {
    async match(key: string) {
      const held = pages.get(key);
      return held && held.until > now() ? held.page.clone() : undefined;
    },
    async put(key: string, page: Response) {
      pages.set(key, { page: page.clone(), until: now() + EDGE_CACHE_MS });
    },
  };
}

async function listedPair(age: number, otherModel = MODEL) {
  let clock = DISCOVERY_NOW;
  const [chosen, other] = [
    await renewingSeller(),
    await renewingSeller(otherModel),
  ];
  const index = createDiscoveryIndex({
    storage: createMemoryStorage(),
    now: () => clock,
    limiters: allLimiters(),
    cache: edgeCache(() => clock),
    publishers: {
      mode: PUBLISH_MODES.ALLOWLIST,
      nodeIds: new Set([chosen.nodeId, other.nodeId]),
    },
    network: SOLANA_NETWORKS.DEVNET,
  });
  const reads: string[] = [];
  let broken = '';
  let slowMs = 0;
  const fetch = async (url: string, init?: RequestInit) => {
    if (!init?.method || init.method === 'GET') reads.push(url);
    if (slowMs)
      await delay(slowMs, undefined, { signal: init?.signal ?? undefined });
    if (broken && url.includes(broken))
      return new Response('', { status: 503 });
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
  let chosenCatalog: SignedPublicV2 | undefined;
  const renew = async (seller: typeof chosen, sequence: number) => {
    const { catalog, presence } = await seller.records(sequence, clock);
    await publish(catalog);
    if (seller === chosen) chosenCatalog = catalog;
    return () => publish(presence);
  };
  const chosenFirst = otherModel === MODEL;
  await (
    await renew(chosenFirst ? chosen : other, 1)
  )();
  clock += chosenFirst ? age : 0;
  await (
    await renew(chosenFirst ? other : chosen, 1)
  )();
  clock += chosenFirst ? 0 : age;
  const session = () => devnetCatalogSession(fetch, () => clock, stop.signal);
  const browse = session();
  const resolve = createOfferResolver(browse, session());
  const ids = (await browse.browse()).models.map((row) => row.offerId ?? '');
  assert.equal(ids.length, 2);
  const rows = await Promise.all(ids.map(resolve));
  const idOf = ({ nodeId }: { nodeId: string }) => {
    const id = ids[rows.findIndex((row) => row?.nodeId === nodeId)];
    assert.ok(id);
    return id;
  };
  const id = idOf(chosen);
  const otherId = idOf(other);
  return {
    browse,
    reads,
    stop,
    nodeId: chosen.nodeId,
    renew: (sequence: number) => renew(chosen, sequence),
    async leaveAndRenew(sequence: number) {
      assert.ok(chosenCatalog);
      await publish(await chosen.withdrawal(chosenCatalog, sequence));
      return renew(chosen, sequence + 1);
    },
    otherNodeId: other.nodeId,
    renewOther: (sequence: number) => renew(other, sequence),
    find: async () => (await resolve(id))?.nodeId,
    findOther: async () => (await resolve(otherId))?.nodeId,
    failReads: (model: string) => {
      broken = model;
    },
    slowReads: (ms: number) => {
      slowMs = ms;
    },
    relaunched: session,
    wait: (ms: number) => {
      clock += ms;
    },
  };
}

void test('a list read between a renewed catalog and its presence does not lose the chosen seller', async () => {
  const listed = await listedPair(10_000);
  try {
    listed.wait(NETWORK_CATALOG.REFRESH_MS);
    const announce = await listed.leaveAndRenew(3);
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
    listed.wait(EDGE_CACHE_MS);
    assert.equal(await listed.find(), listed.nodeId);
  } finally {
    listed.stop.abort();
  }
});

void test('two chosen models whose listings expired are read again without disturbing each other', async () => {
  const listed = await listedPair(45_000, OTHER);
  try {
    listed.wait(16_000);
    await (
      await listed.renew(3)
    )();
    await (
      await listed.renewOther(3)
    )();
    listed.slowReads(30);
    const first = listed.find();
    await delay(10);
    assert.deepEqual(await Promise.all([first, listed.findOther()]), [
      listed.nodeId,
      listed.otherNodeId,
    ]);
  } finally {
    listed.stop.abort();
  }
});

void test('models of sellers that left keep their own five second limit', async () => {
  const listed = await listedPair(45_000, OTHER);
  try {
    listed.wait(16_000);
    await listed.browse.browse();
    const before = listed.reads.length;
    for (let second = 0; second < 5; second++) {
      assert.equal(await listed.find(), undefined);
      assert.equal(await listed.findOther(), undefined);
      listed.wait(900);
    }
    assert.equal(listed.reads.length - before, 2);
  } finally {
    listed.stop.abort();
  }
});

void test('an incomplete list read does not count toward calling a seller gone', async () => {
  const listed = await listedPair(5_000, OTHER);
  try {
    listed.wait(NETWORK_CATALOG.REFRESH_MS);
    listed.failReads(MODEL);
    assert.equal(await listed.browse.sellers(), null);
    listed.failReads('');
    listed.wait(NETWORK_CATALOG.REFRESH_MS - 10_000);
    await (
      await listed.renewOther(3)
    )();
    listed.wait(10_000);
    await listed.renew(3);
    assert.ok((await listed.browse.sellers())?.has(listed.nodeId));
  } finally {
    listed.stop.abort();
  }
});

void test('opening the app while a seller renews never calls it gone', async () => {
  for (const gapMs of [1_000, PUBLISH_RETRY_MS]) {
    const listed = await listedPair(10_000, OTHER);
    try {
      listed.wait(30_000);
      const announce = await listed.leaveAndRenew(3);
      const opened = listed.relaunched();
      let answers = 0;
      for (let second = 0; second < 50; second++) {
        if (second * 1_000 === gapMs) await announce();
        const sellers = await opened.sellers();
        if (sellers) answers += 1;
        assert.ok(!sellers || sellers.has(listed.nodeId), `${gapMs} ${second}`);
        listed.wait(1_000);
      }
      assert.ok(answers > 0);
    } finally {
      listed.stop.abort();
    }
  }
});

void test('a model missing from the first list read after opening is listed again within fifteen seconds', async () => {
  const listed = await listedPair(10_000, OTHER);
  try {
    listed.wait(30_000);
    const announce = await listed.leaveAndRenew(3);
    const opened = listed.relaunched();
    const names = async () =>
      (await opened.browse()).models.map((row) => row.modelId);
    assert.ok(!(await names()).includes(MODEL));
    await announce();
    listed.wait(15_000);
    assert.ok((await names()).includes(MODEL));
  } finally {
    listed.stop.abort();
  }
});

void test('a seller missing from two complete list reads is gone', async () => {
  const listed = await listedPair(10_000, OTHER);
  try {
    listed.wait(NETWORK_CATALOG.REFRESH_MS);
    assert.ok((await listed.browse.sellers())?.has(listed.nodeId));
    for (const sequence of [3, 5]) {
      listed.wait(CATALOG_MS);
      await (
        await listed.renewOther(sequence)
      )();
      await listed.browse.browse();
    }
    const left = await listed.browse.sellers();
    assert.ok(left);
    assert.ok(left.has(listed.otherNodeId));
    assert.equal(left.has(listed.nodeId), false);
  } finally {
    listed.stop.abort();
  }
});

void test('a search that finds nobody looks once more before saying so', async () => {
  const listed = await listedPair(10_000, OTHER);
  try {
    listed.wait(30_000);
    const announce = await listed.leaveAndRenew(3);
    const search = listed.relaunched().lookup(MODEL);
    await delay(200);
    await announce();
    assert.equal((await search).models.length, 1);
  } finally {
    listed.stop.abort();
  }
});
