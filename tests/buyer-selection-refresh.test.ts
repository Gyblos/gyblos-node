import assert from 'node:assert/strict';
import test from 'node:test';

import { createBuyerControlClient } from '@gyblos/buyer/control';
import { selectVerifiedBuyerQuote } from '@gyblos/buyer/selection';
import { createSnapshotCache } from '@gyblos/buyer/selection-cache';
import type { StaticControlSeller } from '@gyblos/buyer/selection-config';
import {
  closeSelectionRefresh,
  createSelectionRefresh,
  refreshWork,
  selectionRefreshFor,
} from '@gyblos/buyer/selection-refresh';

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
  assert.equal(host.queries(), 3);
  host.at(62_000);
  await host.refresh.tick();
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
  assert.equal(host.catalogFailuresLeft(), 0);
  assert.deepEqual([...host.dependencies.stats], stats);
  assert.equal(host.failures(), 0);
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
  const finish = await refresh.begin();
  await refresh.tick();
  assert.equal(reads, 0);
  finish();
  await refresh.tick();
  assert.equal(reads, 1);
  await refresh.close();
});

void test('a selection that starts during a background read stops it and waits for its connection', async (t) => {
  const refresh = createSelectionRefresh(() => 0);
  t.after(() => refresh.close());
  let open = 0;
  let reads = 0;
  let started: () => void = () => {};
  const running = new Promise<void>((resolve) => {
    started = resolve;
  });
  refresh.used(seller(1), {
    snapshot: async (signal) => {
      reads++;
      if (reads > 1) return true;
      open++;
      started();
      return new Promise<boolean>((resolve) => {
        signal.addEventListener('abort', () => {
          open--;
          resolve(false);
        });
      });
    },
  });
  const tick = refresh.tick();
  await running;
  const finish = await refresh.begin();
  assert.equal(open, 0);
  finish();
  await tick;
  await refresh.tick();
  assert.equal(reads, 2);
});

void test('a selection that starts during the identity read leaves the seller connection alone', async (t) => {
  const refresh = createSelectionRefresh(() => 0);
  t.after(() => refresh.close());
  let reads = 0;
  let checked: () => void = () => {};
  const identity = new Promise<boolean>((resolve) => {
    checked = () => resolve(true);
  });
  refresh.used(seller(1), {
    identity: () => identity,
    snapshot: async () => {
      reads++;
      return true;
    },
  });
  const tick = refresh.tick();
  const finish = await refresh.begin();
  checked();
  await tick;
  assert.equal(reads, 0);
  finish();
  await refresh.tick();
  assert.equal(reads, 1);
});

void test('a selection waits for the background connection, not for its discovery write', async (t) => {
  const host = await rig(t);
  assert.equal((await host.select()).ok, true);
  let observing: () => void = () => {};
  const observed = new Promise<void>((resolve) => {
    observing = resolve;
  });
  let write: (accepted: boolean) => void = () => {};
  const written = new Promise<boolean>((resolve) => {
    write = resolve;
  });
  t.after(() => write(true));
  const target = host.run.config.sellers[0]!;
  host.refresh.used(
    target,
    refreshWork(target, {
      ...host.dependencies,
      observeVerified: () => {
        observing();
        return written;
      },
    }),
  );
  host.at(62_000);
  const tick = host.refresh.tick();
  await observed;
  const outcome = await Promise.race([
    host.refresh.begin().then((finish) => {
      finish();
      return 'started';
    }),
    new Promise<string>((resolve) => {
      setTimeout(() => resolve('held'), 200).unref();
    }),
  ]);
  write(true);
  await tick;
  assert.equal(outcome, 'started');
});

void test('a background read does not wait for a slow native dial to settle', async (t) => {
  const host = await rig(t);
  const target = host.run.config.sellers[0]!;
  let closes = 0;
  const work = refreshWork(target, {
    ...host.dependencies,
    snapshots: createSnapshotCache(),
    connect: async () => {
      const client = await host.dependencies.connect();
      return Object.assign(client, {
        getCatalog: () => Promise.reject(new Error('Synthetic dial failure')),
        close: () => {
          closes++;
          return new Promise<void>(() => {});
        },
      });
    },
  });
  const outcome = await Promise.race([
    work
      .snapshot(AbortSignal.timeout(5_000), () => {})
      .then(
        () => 'settled',
        () => 'settled',
      ),
    new Promise<string>((resolve) => {
      setTimeout(() => resolve('held'), 200).unref();
    }),
  ]);
  assert.equal(outcome, 'settled');
  assert.equal(closes, 1);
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
  for (const index of [1, 2, 3, 4, 5, 6, 7, 8, 1, 9])
    refresh.used(seller(index), {
      snapshot: work(index),
      identity: work(index),
    });
  await refresh.tick();
  assert.deepEqual(
    [...new Set(read)].sort((a, b) => a - b),
    [1, 3, 4, 5, 6, 7, 8, 9],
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

void test('closing aborts the read in flight and ignores later use', async () => {
  const refresh = createSelectionRefresh(() => 0);
  let aborted = false;
  let started: () => void = () => {};
  const running = new Promise<void>((resolve) => {
    started = resolve;
  });
  refresh.used(seller(1), {
    snapshot: (signal) =>
      new Promise<boolean>((resolve) => {
        started();
        signal.addEventListener('abort', () => {
          aborted = true;
          resolve(false);
        });
      }),
  });
  const tick = refresh.tick();
  await running;
  await refresh.close();
  await tick;
  assert.equal(aborted, true);
  let reads = 0;
  refresh.used(seller(2), {
    snapshot: async () => {
      reads++;
      return true;
    },
  });
  await refresh.tick();
  assert.equal(reads, 0);
});

void test('a buyer endpoint keeps one refresh, closed with it', async () => {
  const endpoint = {};
  const refresh = selectionRefreshFor(endpoint);
  assert.equal(selectionRefreshFor(endpoint), refresh);
  await closeSelectionRefresh(endpoint);
  let reads = 0;
  selectionRefreshFor(endpoint).used(seller(1), {
    snapshot: async () => {
      reads++;
      return true;
    },
  });
  await selectionRefreshFor(endpoint).tick();
  assert.equal(reads, 0);
});
