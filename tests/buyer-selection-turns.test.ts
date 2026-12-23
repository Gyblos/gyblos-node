import assert from 'node:assert/strict';
import test from 'node:test';

import { createBuyerControlClient } from '@gyblos/buyer/control';
import { selectVerifiedBuyerQuote } from '@gyblos/buyer/selection';
import { createSnapshotCache } from '@gyblos/buyer/selection-cache';
import { createSelectionRefresh } from '@gyblos/buyer/selection-refresh';
import { TRANSPORT_LIMITS } from '@gyblos/config';

import { batchDeferred } from './support/batch-deferred';
import { selectionFixture } from './support/buyer-selection';

async function rig(t: test.TestContext) {
  const run = await selectionFixture();
  t.after(() => run.wire.close());
  const refresh = createSelectionRefresh(run.context.now);
  t.after(() => refresh.close());
  const gate = batchDeferred<void>();
  const dialed = batchDeferred<void>();
  let open = 0;
  let dials = 0;
  const failures: string[] = [];
  const dependencies = {
    ...run.dependencies,
    snapshots: createSnapshotCache(),
    refresh,
    onSellerFailure: ({ code }: { code: string }) => {
      failures.push(code);
    },
    connect: async () => {
      dials++;
      if (open >= TRANSPORT_LIMITS.maxPeerConnections)
        throw new Error('The seller holds a connection of this buyer');
      open++;
      dialed.resolve();
      await gate.promise;
      const client = createBuyerControlClient(
        { ...run.wire.transport, remoteNodeId: run.catalog.nodeId },
        { ...run.trust(), now: run.context.now },
      );
      return Object.assign(client, {
        close: async () => {
          open--;
        },
      });
    },
  };
  const config = { ...run.config, pinnedNodeId: run.catalog.nodeId };
  return {
    refresh,
    gate,
    dialed: dialed.promise,
    dials: () => dials,
    failures,
    select: (signal?: AbortSignal) =>
      selectVerifiedBuyerQuote(config, dependencies, signal),
  };
}

void test('two requests for the same chosen seller take turns on its only connection', async (t) => {
  const host = await rig(t);
  const first = host.select();
  await host.dialed;
  const second = host.select();
  host.gate.resolve();
  assert.equal((await first).ok, true);
  assert.equal((await second).ok, true);
  assert.deepEqual(host.failures, []);
});

void test('a cancelled request leaves the queue for its seller without dialing it', async (t) => {
  const host = await rig(t);
  const first = host.select();
  await host.dialed;
  const stop = new AbortController();
  const cancelled = host.select(stop.signal);
  const last = host.select();
  stop.abort();
  assert.equal((await cancelled).ok, false);
  assert.equal(host.dials(), 1);
  host.gate.resolve();
  assert.equal((await first).ok, true);
  assert.equal((await last).ok, true);
  assert.deepEqual(host.failures, []);
});

void test('only requests for the same seller wait for each other', async (t) => {
  const { refresh } = await rig(t);
  const finish = await refresh.begin('a');
  (await refresh.begin('b'))();
  (await refresh.begin())();
  let entered = false;
  const waiting = refresh.begin('a').then((done) => {
    entered = true;
    return done;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(entered, false);
  finish();
  (await waiting)();
  (await refresh.begin('a'))();
});
