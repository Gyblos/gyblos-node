// Work a free buyer remembers between requests: a seller's verified catalog and presence while they stay
// current (the next request only asks for a quote), dropped after any failure. Identity checks are never
// remembered. Loopback control seller; no network.
import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { BUYER_SELECTION } from '@gyblos/buyer/constants';
import { createBuyerControlClient, SellerRefusal } from '@gyblos/buyer/control';
import { selectVerifiedBuyerQuote } from '@gyblos/buyer/selection';
import { createSnapshotCache } from '@gyblos/buyer/selection-cache';
import { CONTROL_CODES } from '@gyblos/protocol/constants';
import type { PublicCatalogV2 } from '@gyblos/protocol/control-types';
import { controlFail } from '@gyblos/protocol/control-validation';
import { signPublicV2 } from '@gyblos/protocol/public-v2';

import { selectionFixture } from './support/buyer-selection';

async function rig(t: test.TestContext) {
  const run = await selectionFixture();
  t.after(() => run.wire.close());
  const snapshots = createSnapshotCache();
  let failNext = false;
  let staleNext = false;
  let expiredNext = false;
  let expiredControlNext = false;
  let staleCatalogs = 0;
  let connects = 0;
  let closes = 0;
  let dialDelayMs = 0;
  let offerDelayMs = 0;
  const dependencies = {
    ...run.dependencies,
    snapshots,
    // A fresh connection per request, as in production: nothing carries over but the cache.
    connect: async () => {
      connects++;
      if (dialDelayMs) await delay(dialDelayMs);
      const client = createBuyerControlClient(
        { ...run.wire.transport, remoteNodeId: run.catalog.nodeId },
        { ...run.trust(), now: run.context.now },
      );
      const original = client.requestOffer.bind(client);
      const catalog = client.getCatalog.bind(client);
      const close = client.close.bind(client);
      return Object.assign(client, {
        close: () => {
          closes++;
          return close();
        },
        getCatalog: (...args: Parameters<typeof catalog>) => {
          if (staleCatalogs > 0) {
            staleCatalogs--;
            throw new SellerRefusal(CONTROL_CODES.STALE);
          }
          return catalog(...args);
        },
        requestOffer: async (
          ...args: Parameters<typeof client.requestOffer>
        ) => {
          if (failNext) {
            failNext = false;
            throw new Error('Synthetic quote failure');
          }
          if (staleNext) {
            staleNext = false;
            controlFail(CONTROL_CODES.STALE);
          }
          if (expiredNext) {
            expiredNext = false;
            throw new SellerRefusal(CONTROL_CODES.EXPIRED);
          }
          if (expiredControlNext) {
            expiredControlNext = false;
            controlFail(CONTROL_CODES.EXPIRED);
          }
          if (offerDelayMs) await delay(offerDelayMs);
          return original(...args);
        },
      });
    },
  };
  // Quote failures cool a seller down; these requests are about the cache, not the cooldown.
  const select = async () => {
    dependencies.stats.clear();
    return selectVerifiedBuyerQuote(run.config, dependencies);
  };
  return {
    run,
    select,
    failOnce: () => {
      failNext = true;
    },
    staleCatalogs: (count: number) => {
      staleCatalogs = count;
    },
    staleOnce: () => {
      staleNext = true;
    },
    expiredOnce: () => {
      expiredNext = true;
    },
    expiredControlOnce: () => {
      expiredControlNext = true;
    },
    delayDial: (ms: number) => {
      dialDelayMs = ms;
    },
    delayOffer: (ms: number) => {
      offerDelayMs = ms;
    },
    dependencies,
    connects: () => connects,
    closes: () => closes,
  };
}

void test('a seller verified on one request is only asked for a quote on the next', async (t) => {
  const host = await rig(t);
  assert.equal((await host.select()).ok, true);
  // Catalog, presence and quote.
  assert.equal(host.run.wire.queries, 3);
  assert.equal((await host.select()).ok, true);
  assert.equal(host.run.wire.queries, 4);
  assert.equal(host.connects(), 2);
});

void test('any other failure of a remembered quote counts and drops the memory', async (t) => {
  const host = await rig(t);
  assert.equal((await host.select()).ok, true);
  host.failOnce();
  assert.equal((await host.select()).ok, false);
  const before = host.run.wire.queries;
  assert.equal((await host.select()).ok, true);
  assert.equal(host.run.wire.queries - before, 3);
});

void test('a remembered seller whose identity is refused is not used', async (t) => {
  const host = await rig(t);
  assert.equal((await host.select()).ok, true);
  const before = host.run.wire.queries;
  const result = await selectVerifiedBuyerQuote(
    { ...host.run.config, identity: { rpcUrl: 'http://127.0.0.1:1/' } },
    { ...host.dependencies, verifyIdentity: async () => false },
  );
  assert.equal(result.ok, false);
  assert.equal(host.run.wire.queries, before);
});

void test('a snapshot about to expire, or under a withdrawal, is not used', () => {
  const cache = createSnapshotCache();
  const seller = {
    owner: 'o',
    nodeId: 'n',
    relayUrl: null,
    directAddresses: [],
  };
  const known = (expiresAt: number) =>
    ({
      catalog: { expiresAt: 10_000_000 },
      presence: { expiresAt },
      withdrawal: null,
    }) as never;
  const signed = {} as never;
  cache.set(seller, known(BUYER_SELECTION.snapshotMarginMs + 1001), signed);
  assert.ok(cache.get(seller, 1000));
  assert.equal(cache.get(seller, 1001), undefined);
  cache.set(seller, known(1_000_000), signed);
  assert.equal(
    cache.get({ ...seller, withdrawal: {} as never }, 1000),
    undefined,
  );
  assert.ok(cache.get({ ...seller, owner: 'o' }, 1000));
  assert.equal(cache.get({ ...seller, owner: 'other' }, 1000), undefined);
});

void test('a seller that replaced its catalog is asked again in the same request, not cooled down', async (t) => {
  const host = await rig(t);
  assert.equal((await host.select()).ok, true);
  host.staleOnce();
  const before = host.run.wire.queries;
  const result = await selectVerifiedBuyerQuote(
    host.run.config,
    host.dependencies,
  );
  assert.equal(result.ok, true);
  // The refused quote was not sent (the synthetic refusal is local), then catalog, presence and quote.
  assert.equal(host.run.wire.queries - before, 3);
  const seller = host.run.config.sellers[0]!.nodeId;
  assert.equal(
    host.dependencies.stats.get(seller)?.cooldownUntil ?? null,
    null,
  );
});

void test('a seller whose records expired is asked again in the same request, not cooled down', async (t) => {
  const host = await rig(t);
  assert.equal((await host.select()).ok, true);
  host.expiredOnce();
  const before = host.run.wire.queries;
  const result = await selectVerifiedBuyerQuote(
    host.run.config,
    host.dependencies,
  );
  assert.equal(result.ok, true);
  assert.equal(host.run.wire.queries - before, 3);
  const seller = host.run.config.sellers[0]!.nodeId;
  assert.equal(
    host.dependencies.stats.get(seller)?.cooldownUntil ?? null,
    null,
  );
});

void test('an expired refusal on a freshly fetched snapshot cools the seller down without a retry', async (t) => {
  const host = await rig(t);
  host.expiredOnce();
  const before = host.run.wire.queries;
  const result = await selectVerifiedBuyerQuote(
    host.run.config,
    host.dependencies,
  );
  assert.equal(result.ok, false);
  assert.equal(host.run.wire.queries - before, 2);
  const seller = host.run.config.sellers[0]!.nodeId;
  assert.ok((host.dependencies.stats.get(seller)?.cooldownUntil ?? 0) > 0);
});

void test('a non-refusal EXPIRED on a remembered catalog is not retried and cools the seller down', async (t) => {
  const host = await rig(t);
  assert.equal((await host.select()).ok, true);
  host.expiredControlOnce();
  const before = host.run.wire.queries;
  const result = await selectVerifiedBuyerQuote(
    host.run.config,
    host.dependencies,
  );
  assert.equal(result.ok, false);
  assert.equal(host.run.wire.queries - before, 0);
  const seller = host.run.config.sellers[0]!.nodeId;
  assert.ok((host.dependencies.stats.get(seller)?.cooldownUntil ?? 0) > 0);
});

void test('a warm quote is not timed out by a dial that a cold request pays under the snapshot deadline', async (t) => {
  const host = await rig(t);
  host.delayDial(400);
  host.delayOffer(200);
  const dependencies = { ...host.dependencies, windowMs: 500 };
  const cold = await selectVerifiedBuyerQuote(host.run.config, dependencies);
  assert.equal(cold.ok, true);
  const warm = await selectVerifiedBuyerQuote(host.run.config, dependencies);
  assert.equal(warm.ok, true);
});

void test('a request for a newly listed model refreshes a remembered catalog that lacks it', async (t) => {
  const host = await rig(t);
  assert.equal((await host.select()).ok, true);
  const source = host.run;
  const selection = {
    ...host.run.config.request.selection,
    modelId: 'fresh-model',
  };
  const catalog: PublicCatalogV2 = {
    ...source.catalog,
    sequence: 10,
    models: [
      ...source.catalog.models,
      { ...source.catalog.models[0]!, modelId: selection.modelId },
    ],
  };
  source.context.catalog = await signPublicV2(catalog, source.nodeSigner);
  source.context.models = [
    ...source.context.models,
    { ...source.context.models[0]!, selection },
  ];
  const request = {
    ...host.run.config,
    request: { ...host.run.config.request, selection },
  };
  const warm = await selectVerifiedBuyerQuote(request, host.dependencies);
  assert.equal(warm.ok, true);
});

void test('a cancelled request closes a remembered seller connection that is still dialing', async (t) => {
  const host = await rig(t);
  assert.equal((await host.select()).ok, true);
  host.delayDial(300);
  let expectedConnects = 1;
  let expectedCloses = 1;
  for (const abortAtMs of [50, 290]) {
    expectedConnects++;
    expectedCloses++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), abortAtMs);
    const began = Date.now();
    const result = await selectVerifiedBuyerQuote(
      host.run.config,
      host.dependencies,
      controller.signal,
    );
    clearTimeout(timer);
    const elapsed = Date.now() - began;
    assert.equal(result.ok, false);
    assert.equal(host.connects(), expectedConnects);
    assert.equal(host.closes(), expectedCloses);
    assert.ok(elapsed < 2000, `the cancelled request took ${elapsed} ms`);
  }
});

void test('a warm request whose dial outlasts the snapshot deadline stays bounded', async (t) => {
  const host = await rig(t);
  assert.equal((await host.select()).ok, true);
  host.delayDial(1500);
  const dependencies = { ...host.dependencies, snapshotMs: 300, windowMs: 100 };
  const began = Date.now();
  const result = await selectVerifiedBuyerQuote(host.run.config, dependencies);
  const elapsed = Date.now() - began;
  assert.equal(result.ok, false);
  assert.ok(elapsed < 1000, `the warm request took ${elapsed} ms`);
});

void test('a remembered snapshot is not refetched when the rejection is not about the catalog', async (t) => {
  const host = await rig(t);
  assert.equal((await host.select()).ok, true);
  const request = {
    ...host.run.config,
    request: { ...host.run.config.request, maxTokens: 10_000_000 },
  };
  const before = host.run.wire.queries;
  const rejected = await selectVerifiedBuyerQuote(request, host.dependencies);
  assert.equal(rejected.ok, false);
  assert.equal(host.run.wire.queries - before, 0);
});

void test('a pinned rejection does not refetch when the pin catalog lists the model', async (t) => {
  const host = await rig(t);
  assert.equal((await host.select()).ok, true);
  const seller = host.run.config.sellers[0]!;
  const request = {
    ...host.run.config,
    pinnedNodeId: seller.nodeId,
    request: { ...host.run.config.request, maxTokens: 10_000_000 },
  };
  const before = host.run.wire.queries;
  const rejected = await selectVerifiedBuyerQuote(request, host.dependencies);
  assert.equal(rejected.ok, false);
  assert.equal(host.run.wire.queries - before, 0);
});

void test('a full memory forgets expired sellers before the current ones', () => {
  const cache = createSnapshotCache();
  const later = Date.now() + 10 * 60_000;
  const known = (expiresAt: number) =>
    ({
      catalog: { expiresAt: later },
      presence: { expiresAt },
      withdrawal: null,
    }) as never;
  const seller = (nodeId: string) => ({
    owner: 'o',
    nodeId,
    relayUrl: null,
    directAddresses: [],
  });
  cache.set(seller('current'), known(later), {} as never);
  for (let index = 1; index < BUYER_SELECTION.maxCachedSellers; index++)
    cache.set(seller(`gone-${index}`), known(0), {} as never);
  cache.set(seller('new'), known(later), {} as never);
  assert.ok(cache.get(seller('current'), Date.now()));
  assert.ok(cache.get(seller('new'), Date.now()));
});

for (const failures of [1, 2])
  void test(`fresh catalog stale ${failures} times retries once without cooling the seller`, async (t) => {
    const host = await rig(t);
    host.staleCatalogs(failures);
    const result = await host.select();
    assert.equal(result.ok, failures === 1);
    assert.equal(host.connects(), 2);
    assert.equal(
      host.dependencies.stats.get(host.run.config.sellers[0]!.nodeId)
        ?.failures ?? 0,
      0,
    );
  });
