import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEVNET, DEVNET_USDC } from '@gyblos/config';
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
const PRESENCE_MS = 90_000;

async function renewingSeller() {
  const source = await discoverySeller({
    modelId: MODEL,
    presenceLifetimeMs: PRESENCE_MS,
  });
  return {
    nodeId: source.catalog.nodeId,
    async records(sequence: number, issuedAt: number) {
      const catalog = {
        ...source.catalog,
        sequence,
        issuedAt,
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

void test('a list read between a renewed catalog and its presence does not lose the chosen seller', async () => {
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
  const fetch = async (url: string, init?: RequestInit) =>
    index.request(url, init);
  const stop = new AbortController();
  const publish = (record: SignedPublicV2) =>
    publishRecord({
      baseUrl: 'https://discovery.gyblos.com/v1',
      record,
      signal: stop.signal,
      fetch,
      timeoutMs: NETWORK_CATALOG.REQUEST_MS,
    });
  try {
    for (const seller of [chosen, other]) {
      const { catalog, presence } = await seller.records(1, clock);
      await publish(catalog);
      await publish(presence);
    }
    const browse = devnetCatalogSession(fetch, () => clock, stop.signal);
    const search = devnetCatalogSession(fetch, () => clock, stop.signal);
    const resolve = createOfferResolver(browse, search);
    const shown = (await browse.browse()).models;
    assert.equal(shown.length, 2);
    const ids = shown.map(({ offerId }) => offerId ?? '');
    const owners = await Promise.all(ids.map(resolve));
    const id = ids[owners.findIndex((row) => row?.nodeId === chosen.nodeId)];
    assert.ok(id);

    clock += NETWORK_CATALOG.REFRESH_MS;
    const renewed = await chosen.records(3, clock);
    await publish(renewed.catalog);
    assert.equal((await browse.browse()).models.length, 1);
    await publish(renewed.presence);
    assert.equal((await resolve(id))?.nodeId, chosen.nodeId);
    assert.ok((await browse.sellers())?.has(chosen.nodeId));

    clock += NETWORK_CATALOG.REFRESH_MS;
    assert.equal((await browse.browse()).models.length, 2);
    assert.equal((await resolve(id))?.nodeId, chosen.nodeId);
  } finally {
    stop.abort();
  }
});
