import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { guardConfirmedListing } from '@gyblos/buyer/confirmed-listing';
import { BUYER_DISCOVERY } from '@gyblos/buyer/constants';
import { discoverBuyerSellers } from '@gyblos/buyer/discovery';
import { selectWinner } from '@gyblos/buyer/free-selection';
import { UnpricedSellerError } from '@gyblos/buyer/listing-record';
import type { ConfirmedListing } from '@gyblos/buyer/selection-config';
import { fetchSellers, publishRecord } from '@gyblos/discovery-http';
import { createSellerPublisher } from '@gyblos/node/publisher';
import {
  PUBLIC_RECORD_KINDS,
  type PublicRecordKind,
} from '@gyblos/protocol/constants';

import {
  discoveryHome,
  discoveryResponse,
  discoveryRun,
} from './support/buyer-discovery';
import { memoryCache } from './support/discovery-index-fixture';
import { memoryEndpoint } from './support/memory-endpoint';
import { publicationIndex } from './support/publication-index';
import { sellerPublicationFixture } from './support/seller-publication';

type Run = Awaited<ReturnType<typeof discoveryRun>>;
type Page = () => Response | Promise<Response>;

async function rig(t: test.TestContext, pages: (run: Run) => Page[]) {
  const home = await discoveryHome();
  t.after(() => home.close());
  const run = await discoveryRun();
  t.after(() => run.wire.close());
  const queue = pages(run);
  const reads: string[] = [];
  const pauses: number[] = [];
  let onPause = () => {};
  const discover = (
    config: Parameters<typeof discoverBuyerSellers>[0] = run.config,
    options: Partial<Parameters<typeof discoverBuyerSellers>[2]> = {},
  ) =>
    discoverBuyerSellers(config, home.state, {
      fetch: async (url) => {
        reads.push(String(url));
        const page = queue[Math.min(reads.length, queue.length) - 1]!;
        return page();
      },
      now: run.context.now,
      renewalPause: async (ms, signal) => {
        pauses.push(ms);
        onPause();
        signal.throwIfAborted();
      },
      ...options,
    });
  return {
    home,
    run,
    reads,
    pauses,
    discover,
    onPause: (action: () => void) => {
      onPause = action;
    },
  };
}
const empty: Page = () => discoveryResponse([]);
const listing =
  (run: Run): Page =>
  () =>
    discoveryResponse([run.entry]);
const WAITED = [BUYER_DISCOVERY.renewalWaitMs];

void test('a seller read between its renewed catalog and its presence is found by one read after the wait, past the cached page', async (t) => {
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
  let held: (() => void) | undefined;
  let inGap = () => {};
  const gap = new Promise<void>((resolve) => (inGap = resolve));
  const kinds: PublicRecordKind[] = [];
  const publisher = createSellerPublisher({
    records: run.records,
    now: run.context.now,
    canPublish: () => true,
    publish: async (record, signal) => {
      kinds.push(record.record.kind);
      if (record.record.kind === PUBLIC_RECORD_KINDS.PRESENCE) {
        inGap();
        await new Promise<void>((resolve) => (held = resolve));
      }
      await publishRecord({
        baseUrl: index.baseUrl,
        record,
        signal,
        fetch: globalThis.fetch,
      });
    },
  });
  t.after(() => {
    held?.();
    return publisher.stop();
  });
  const published = publisher.tick();
  await gap;
  const model = run.catalog.models[0]!.modelId;
  const listed = () =>
    fetchSellers({
      baseUrl: index.baseUrl,
      model,
      fetch: globalThis.fetch,
      now: run.context.now,
      limit: BUYER_DISCOVERY.pageSize,
    });
  assert.equal((await listed()).sellers.length, 0);
  const { config, wire } = await discoveryRun();
  t.after(() => wire.close());
  const { owner, nodeId } = run.catalog;
  const pauses: number[] = [];
  const found = await discoverBuyerSellers(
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
      renewalPause: async (ms) => {
        pauses.push(ms);
        held!();
        assert.equal(await published, true);
      },
    },
  );
  assert.deepEqual(kinds, [
    PUBLIC_RECORD_KINDS.CATALOG,
    PUBLIC_RECORD_KINDS.PRESENCE,
  ]);
  assert.equal((await listed()).sellers.length, 0);
  assert.deepEqual(
    found.sellers.map((seller) => seller.nodeId),
    [nodeId],
  );
  assert.deepEqual(pauses, WAITED);
});

void test('a listed seller is found by one index read, with no wait', async (t) => {
  for (const pinned of [false, true]) {
    const host = await rig(t, (run) => [listing(run)]);
    const { nodeId } = host.run.config.sellers[0]!;
    const found = await host.discover({
      ...host.run.config,
      ...(pinned ? { pinnedNodeId: nodeId } : {}),
    });
    assert.equal(found.sellers.length, 1);
    assert.equal(host.reads.length, 1);
    assert.deepEqual(host.pauses, []);
  }
});

void test('a seller this buyer still remembers is used through the gap, with no wait', async (t) => {
  const host = await rig(t, (run) => [listing(run), empty]);
  await host.discover();
  const found = await host.discover();
  assert.equal(found.sellers.length, 1);
  assert.equal(host.reads.length, 2);
  assert.deepEqual(host.pauses, []);
});

void test('another usable seller answers at once unless the missing one is pinned', async (t) => {
  const host = await rig(t, (run) => [listing(run)]);
  const missing = await discoveryRun();
  t.after(() => missing.wire.close());
  const config = {
    ...host.run.config,
    sellers: [...host.run.config.sellers, ...missing.config.sellers],
  };
  assert.equal((await host.discover(config)).sellers.length, 1);
  assert.deepEqual(host.pauses, []);
  await host.discover({
    ...config,
    pinnedNodeId: missing.config.sellers[0]!.nodeId,
  });
  assert.deepEqual(host.pauses, WAITED);
  assert.equal(host.reads.length, 3);
});

void test('a seller still unlisted after the wait is refused after exactly one more read', async (t) => {
  const host = await rig(t, () => [empty]);
  assert.deepEqual((await host.discover()).sellers, []);
  assert.deepEqual(host.pauses, WAITED);
  const limits = host.reads.map((url) =>
    new URL(url).searchParams.get('limit'),
  );
  assert.equal(limits.length, 2);
  assert.notEqual(limits[0], limits[1]);
});

void test('a seller found only in the index is waited for when it is pinned and not excluded', async (t) => {
  for (const excluded of [false, true]) {
    const host = await rig(t, (run) => [empty, listing(run)]);
    const { nodeId } = host.run.catalog;
    const found = await host.discover(
      {
        ...host.run.config,
        sellers: [],
        identity: { rpcUrl: 'https://rpc.test' },
        pinnedNodeId: nodeId,
        discovery: { ...host.run.config.discovery, open: true },
      },
      {
        verifyIdentity: async () => true,
        openRelay: 'https://relay.test',
        excluded: new Set(excluded ? [nodeId] : []),
      },
    );
    assert.deepEqual(
      found.sellers.map((seller) => seller.nodeId),
      excluded ? [] : [nodeId],
    );
    assert.deepEqual(host.pauses, excluded ? [] : WAITED);
  }
});

void test('no wait when the read was partial, the seller failed its identity check or nobody asked for one', async (t) => {
  const partial = await rig(t, () => [() => discoveryResponse([], 'more')]);
  const { config } = partial.run;
  await partial.discover({
    ...config,
    discovery: { ...config.discovery, maxPages: 1 },
  });
  assert.deepEqual(partial.pauses, []);

  const untrusted = await rig(t, () => [empty]);
  await untrusted.discover(untrusted.run.config, {
    verifyIdentity: async () => false,
  });
  assert.deepEqual(untrusted.pauses, []);

  const direct = await rig(t, () => [empty]);
  await direct.discover(direct.run.config, { renewalPause: undefined });
  assert.equal(direct.reads.length, 1);
});

void test('a second read that fails keeps the refusal, and a cancelled wait stops the request', async (t) => {
  const failing = await rig(t, () => [
    empty,
    () => {
      throw new Error('synthetic index outage');
    },
  ]);
  assert.deepEqual((await failing.discover()).sellers, []);
  assert.equal(failing.reads.length, 2);

  const cancelled = await rig(t, () => [empty]);
  const caller = new AbortController();
  cancelled.onPause(() => caller.abort());
  await assert.rejects(
    cancelled.discover(cancelled.run.config, { signal: caller.signal }),
    { name: 'AbortError' },
  );
  assert.equal(cancelled.reads.length, 1);
});

async function winnerRig(t: test.TestContext, pages: (run: Run) => Page[]) {
  const directory = await mkdtemp(join(tmpdir(), 'buyer-renewal-'));
  const previous = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = directory;
  t.after(async () => {
    if (previous === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = previous;
    await rm(directory, { recursive: true, force: true });
  });
  const host = await rig(t, pages);
  const queue = pages(host.run);
  let reads = 0;
  const select = (route?: Parameters<typeof selectWinner>[5]) =>
    selectWinner(
      {
        config: host.run.config,
        discovery: host.home.state,
        stats: { rows: new Map(), save: async () => {} },
      },
      {
        endpoint: memoryEndpoint(host.run),
        buyer: host.run.request.params.buyer,
        relayOnly: false,
        now: host.run.context.now,
        fetch: async () => {
          reads++;
          return queue[Math.min(reads, queue.length) - 1]!();
        },
      },
      new Set(),
      new AbortController().signal,
      host.run.config.request,
      route,
    );
  return { ...host, select, indexReads: () => reads };
}

void test('a selection waits out the gap of its only seller and reads the index once when it is listed', async (t) => {
  const renewing = await winnerRig(t, (run) => [empty, listing(run)]);
  const winner = await renewing.select();
  assert.equal(winner.nodeId, renewing.run.catalog.nodeId);
  assert.equal(renewing.indexReads(), 2);

  const healthy = await winnerRig(t, (run) => [listing(run)]);
  await healthy.select();
  assert.equal(healthy.indexReads(), 1);
});

void test('a selection that another one follows leaves the wait to the last', async (t) => {
  const host = await winnerRig(t, (run) => [empty, listing(run)]);
  await assert.rejects(host.select({ fallbackNext: true }));
  assert.equal(host.indexReads(), 1);
});

function listingGuard(options: { accept?: boolean; pinned?: boolean } = {}) {
  const recorded: ConfirmedListing[] = [];
  return {
    recorded,
    guard: {
      accept: false,
      pinned: true,
      ...options,
      read: async () => recorded,
      record: async (listing: ConfirmedListing) => {
        recorded.push(listing);
      },
      held: new Map(),
    },
  };
}

void test('a pinned seller remembered from the index but never paid gets its listed price from one more read', async (t) => {
  const host = await winnerRig(t, (run) => [
    listing(run),
    empty,
    listing(run),
    empty,
  ]);
  await host.select();
  const inGap = await host.select();
  assert.equal(host.indexReads(), 2);
  const { guard, recorded } = listingGuard();
  await guardConfirmedListing(guard, inGap);
  assert.equal(host.indexReads(), 3);
  assert.equal(recorded.length, 1);

  await guardConfirmedListing(guard, await host.select());
  assert.equal(host.indexReads(), 4);
});

void test('a pinned seller still unlisted after the second read is refused as unverified', async (t) => {
  const host = await winnerRig(t, (run) => [listing(run), empty]);
  await host.select();
  const { guard, recorded } = listingGuard();
  await assert.rejects(
    guardConfirmedListing(guard, await host.select()),
    UnpricedSellerError,
  );
  assert.equal(host.indexReads(), 3);
  assert.deepEqual(recorded, []);
});

void test('no second read when the price is listed or the request does not need the index price', async (t) => {
  const host = await winnerRig(t, (run) => [listing(run), empty]);
  const listed = await host.select();
  await guardConfirmedListing(listingGuard().guard, listed);
  assert.equal(host.indexReads(), 1);
  const unlisted = await host.select();
  for (const options of [{ accept: true }, { pinned: false }])
    await guardConfirmedListing(listingGuard(options).guard, unlisted);
  assert.equal(host.indexReads(), 2);
});
