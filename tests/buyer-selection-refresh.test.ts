// Background refresh of a recently used seller's catalog and presence: a request after the refresh
// only asks for a quote, a failed refresh costs the seller nothing, and only a few recently used
// sellers are refreshed, one at a time. Loopback control seller, deterministic clock; no network.
import assert from 'node:assert/strict';
import test from 'node:test';

import { createBuyerControlClient } from '@gyblos/buyer/control';
import { selectVerifiedBuyerQuote } from '@gyblos/buyer/selection';
import { createSnapshotCache } from '@gyblos/buyer/selection-cache';
import type { StaticControlSeller } from '@gyblos/buyer/selection-config';
import { createSelectionRefresh } from '@gyblos/buyer/selection-refresh';

import { selectionFixture } from './support/buyer-selection';

async function rig(t: test.TestContext) {
  const run = await selectionFixture();
  t.after(() => run.wire.close());
  const refresh = createSelectionRefresh(run.context.now);
  t.after(() => refresh.close());
  const start = run.context.now();
  let failCatalogs = 0;
  let failures = 0;
  const dependencies = {
    ...run.dependencies,
    snapshots: createSnapshotCache(),
    refresh,
    onSellerFailure: () => {
      failures++;
    },
    connect: async () => {
      const client = createBuyerControlClient(
        { ...run.wire.transport, remoteNodeId: run.catalog.nodeId },
        { ...run.trust(), now: run.context.now },
      );
      const catalog = client.getCatalog.bind(client);
      return Object.assign(client, {
        getCatalog: (...args: Parameters<typeof catalog>) => {
          if (failCatalogs > 0) {
            failCatalogs--;
            throw new Error('Synthetic catalog failure');
          }
          return catalog(...args);
        },
      });
    },
  };
  return {
    run,
    refresh,
    dependencies,
    // Moves both clocks; the seller stays ready at every step.
    at(offsetMs: number) {
      const now = start + offsetMs;
      run.setNow(now);
      run.setReadiness({ observedAt: now, validUntil: now + 20_000 });
    },
    select: () => selectVerifiedBuyerQuote(run.config, dependencies),
    queries: () => run.wire.queries,
    failCatalogs: (count: number) => {
      failCatalogs = count;
    },
    catalogFailuresLeft: () => failCatalogs,
    failures: () => failures,
  };
}

const seller = (index: number): StaticControlSeller => ({
  owner: `owner-${index}`,
  nodeId: index.toString(16).padStart(64, '0'),
  relayUrl: null,
  directAddresses: [],
});

void test('a seller refreshed in the background is only asked for a quote 80 s later', async (t) => {
  const host = await rig(t);
  assert.equal((await host.select()).ok, true);
  // Catalog, presence and quote.
  assert.equal(host.queries(), 3);
  host.at(62_000);
  await host.refresh.tick();
  // Catalog and presence, read before the presence leaves the reuse window.
  assert.equal(host.queries(), 5);
  host.at(80_000);
  const before = host.queries();
  assert.equal((await host.select()).ok, true);
  assert.equal(host.queries() - before, 1);
});

void test('a background refresh that is not due reads nothing', async (t) => {
  const host = await rig(t);
  assert.equal((await host.select()).ok, true);
  host.at(30_000);
  await host.refresh.tick();
  assert.equal(host.queries(), 3);
});

void test('a failed background refresh costs the seller nothing and the next request reads inline', async (t) => {
  const host = await rig(t);
  assert.equal((await host.select()).ok, true);
  const stats = structuredClone([...host.dependencies.stats]);
  host.at(62_000);
  host.failCatalogs(1);
  await host.refresh.tick();
  // The background read met the failure.
  assert.equal(host.catalogFailuresLeft(), 0);
  assert.deepEqual([...host.dependencies.stats], stats);
  assert.equal(host.failures(), 0);
  // Forgotten after the failure: no more background reads for it.
  const afterFailure = host.queries();
  host.at(66_000);
  await host.refresh.tick();
  assert.equal(host.queries(), afterFailure);
  host.at(80_000);
  assert.equal((await host.select()).ok, true);
  assert.equal(host.queries() - afterFailure, 3);
});

void test('a seller unused for ten minutes is no longer refreshed', async (t) => {
  const host = await rig(t);
  assert.equal((await host.select()).ok, true);
  host.at(540_000);
  await host.refresh.tick();
  assert.equal(host.queries(), 5);
  host.at(601_000);
  await host.refresh.tick();
  assert.equal(host.queries(), 5);
});

void test('no background read runs while a selection is running', async () => {
  const refresh = createSelectionRefresh(() => 0);
  let reads = 0;
  refresh.used(seller(1), {
    snapshot: async () => {
      reads++;
      return true;
    },
  });
  const finish = refresh.begin();
  await refresh.tick();
  assert.equal(reads, 0);
  finish();
  await refresh.tick();
  assert.equal(reads, 1);
  await refresh.close();
});

void test('only the eight most recently used sellers are refreshed, one read at a time', async () => {
  const refresh = createSelectionRefresh(() => 0);
  const read: number[] = [];
  let running = 0;
  let most = 0;
  const work = (index: number) => async () => {
    running++;
    most = Math.max(most, running);
    await Promise.resolve();
    read.push(index);
    running--;
    return true;
  };
  for (let index = 1; index <= 9; index++)
    refresh.used(seller(index), {
      snapshot: work(index),
      identity: work(index),
    });
  await refresh.tick();
  assert.deepEqual(
    [...new Set(read)].sort((a, b) => a - b),
    [2, 3, 4, 5, 6, 7, 8, 9],
  );
  assert.equal(most, 1);
  await refresh.close();
});

void test('a seller whose identity refresh is refused is forgotten', async () => {
  const refresh = createSelectionRefresh(() => 0);
  let checks = 0;
  refresh.used(seller(1), {
    snapshot: async () => true,
    identity: async () => {
      checks++;
      return false;
    },
  });
  await refresh.tick();
  await refresh.tick();
  assert.equal(checks, 1);
  await refresh.close();
});
