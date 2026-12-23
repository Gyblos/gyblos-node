import assert from 'node:assert/strict';
import test from 'node:test';

import { BUYER_DISCOVERY } from '@gyblos/buyer/constants';
import { discoverBuyerSellers } from '@gyblos/buyer/discovery';
import { listingRenewal } from '@gyblos/buyer/listing-renewal';
import { fetchSellers, publishRecord } from '@gyblos/discovery-http';
import { createSellerPublisher } from '@gyblos/node/publisher';
import { PUBLIC_RECORD_KINDS } from '@gyblos/protocol/constants';

import {
  discoveryHome,
  discoveryResponse,
  discoveryRun,
} from './support/buyer-discovery';
import { memoryCache } from './support/discovery-index-fixture';
import { publicationIndex } from './support/publication-index';
import {
  empty,
  listing,
  refusal,
  renewalRig as rig,
  WAIT_MS,
  type Config,
} from './support/renewal-rig';
import { sellerPublicationFixture } from './support/seller-publication';

void test('a second read past the index cache finds a seller first read between its catalog and its presence', async (t) => {
  const run = await sellerPublicationFixture();
  t.after(() => run.close());
  const home = await discoveryHome();
  t.after(() => home.close());
  const index = await publicationIndex(
    run.context.now,
    run.catalog.nodeId,
    memoryCache().cache,
  );
  t.after(() => index.close());
  let held = () => {};
  let inGap = () => {};
  const gap = new Promise<void>((resolve) => (inGap = resolve));
  const publisher = createSellerPublisher({
    records: run.records,
    now: run.context.now,
    canPublish: () => true,
    publish: async (record, signal) => {
      if (record.record.kind === PUBLIC_RECORD_KINDS.PRESENCE)
        await new Promise<void>((resolve) => {
          held = resolve;
          inGap();
        });
      await publishRecord({
        baseUrl: index.baseUrl,
        record,
        signal,
        fetch: globalThis.fetch,
      });
    },
  });
  t.after(() => {
    held();
    return publisher.stop();
  });
  const published = publisher.tick();
  await gap;
  const { config, wire } = await discoveryRun();
  t.after(() => wire.close());
  const { owner, nodeId } = run.catalog;
  const renewal = listingRenewal(WAIT_MS);
  const discover = () =>
    discoverBuyerSellers(
      {
        ...config,
        sellers: [{ owner, nodeId, relayUrl: null, directAddresses: [] }],
        pinnedNodeId: nodeId,
        discovery: { ...config.discovery, baseUrl: index.baseUrl },
      },
      home.state,
      {
        fetch: globalThis.fetch,
        now: run.context.now,
        ...renewal.reading(),
      },
    );
  assert.deepEqual((await discover()).sellers, []);
  held();
  assert.equal(await published, true);
  const cached = await fetchSellers({
    baseUrl: index.baseUrl,
    model: run.catalog.models[0]!.modelId,
    fetch: globalThis.fetch,
    now: run.context.now,
    limit: BUYER_DISCOVERY.pageSize,
  });
  assert.equal(cached.sellers.length, 0);
  assert.equal(
    await renewal.relist(refusal, new AbortController().signal),
    true,
  );
  assert.deepEqual(
    (await discover()).sellers.map((seller) => seller.nodeId),
    [nodeId],
  );
});

void test('a complete read reports a needed seller it does not list', async (t) => {
  const other = await discoveryRun();
  t.after(() => other.wire.close());
  const host = await rig(t, (run) => [listing(run)]);
  const both = {
    ...host.config,
    sellers: [...host.config.sellers, ...other.config.sellers],
  };
  const listed = host.run.catalog.nodeId;
  const missing = other.catalog.nodeId;
  assert.equal(await host.unlisted(), false);
  assert.equal(await host.unlisted(both), true);
  assert.equal(await host.unlisted({ ...both, pinnedNodeId: listed }), false);
  assert.equal(await host.unlisted({ ...both, pinnedNodeId: missing }), true);
  assert.equal(
    await host.unlisted(both, {
      verifyIdentity: async (seller) => seller.nodeId === listed,
    }),
    false,
  );
});

void test('a pinned seller found only in the index is reported unless this request excluded it', async (t) => {
  const host = await rig(t, () => [empty]);
  const { nodeId } = host.run.catalog;
  const open: Config = {
    ...host.config,
    sellers: [],
    identity: { rpcUrl: 'https://rpc.test' },
    pinnedNodeId: nodeId,
    discovery: { ...host.config.discovery, open: true },
  };
  const options = {
    verifyIdentity: async () => true,
    openRelay: 'https://relay.test',
  };
  assert.equal(await host.unlisted(open, options), true);
  assert.equal(
    await host.unlisted(open, { ...options, excluded: new Set([nodeId]) }),
    false,
  );
  assert.equal(
    await host.unlisted(open, { verifyIdentity: async () => true }),
    false,
  );
});

void test('an empty list is reported when any seller of the public list may answer', async (t) => {
  const host = await rig(t, (run) => [empty, empty, empty, listing(run)]);
  const { pinnedNodeId: _pinned, ...any } = host.config;
  const open: Config = {
    ...any,
    sellers: [],
    identity: { rpcUrl: 'https://rpc.test' },
    discovery: { ...host.config.discovery, open: true },
  };
  const options = {
    verifyIdentity: async () => true,
    openRelay: 'https://relay.test',
  };
  assert.equal(await host.unlisted(open, options), true);
  assert.equal(
    await host.unlisted(open, {
      ...options,
      excluded: new Set([host.run.catalog.nodeId]),
    }),
    false,
  );
  assert.equal(
    await host.unlisted(open, { verifyIdentity: async () => true }),
    false,
  );
  assert.equal(await host.unlisted(open, options), false);
});

void test('a partial read reports nobody', async (t) => {
  const host = await rig(t, () => [() => discoveryResponse([], 'more')]);
  assert.equal(
    await host.unlisted({
      ...host.config,
      discovery: { ...host.config.discovery, maxPages: 1 },
    }),
    false,
  );
});
