import assert from 'node:assert/strict';
import filesystem from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { test, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import {
  batchPoolChannelPaths,
  type BatchPoolPaths,
} from '@gyblos/config/home-payments';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  inspectBatchPool,
  openBatchBuyerPool,
  type BatchBuyerPool,
} from '@gyblos/payments-upto/batch-session';

import { markedLandedRig } from './support/batch-absence';
import { batchDeferred } from './support/batch-deferred';
import { multisellerLoopback } from './support/multiseller-session';
import { closedSlots, readCatalog } from './support/pool-slots';
import { within } from './support/test-deadline';
import { reconciler, REQUEST_ID } from './support/unsent-opening';

function barrier() {
  const entered = batchDeferred<void>();
  const resume = batchDeferred<void>();
  return {
    entered: entered.promise,
    resume: () => resume.resolve(),
    wait: async () => {
      entered.resolve();
      await resume.promise;
    },
  };
}

async function fixture(t: TestContext, opening: boolean) {
  const rig = opening ? await markedLandedRig(t) : undefined;
  const slots = rig ? undefined : await closedSlots(t, '100000');
  const f = slots?.f ?? (await multisellerLoopback(null));
  if (!slots) t.after(f.close);
  const paths = rig?.options.paths ?? f.paths;
  const id =
    rig?.financial.terms.sellerNodeId ??
    (await slots!.fill(1, { refundedAtomic: '0' }))[0]!;
  const balance = barrier();
  const pool = await openBatchBuyerPool({
    paths,
    now: Date.now,
    totalDepositAtomic: '100000',
    backend: async () => ({
      availableBalance: async (terms) => {
        assert.notEqual(terms.sellerNodeId, id);
        await balance.wait();
        return '100000';
      },
      inspect: async () => assert.fail('unexpected inspection'),
      create: async () => assert.fail('unexpected buyer'),
      observe: async () => assert.fail('unexpected observation'),
    }),
  });
  if (rig) {
    await pool.begin(id, REQUEST_ID);
    await rig.financial.seller().close();
  }
  const manager = createBuyerSessionPool({
    ...f.options,
    pool: async () => pool,
    inspect: () => inspectBatchPool(paths),
    probeOpening: async (row, signal) => {
      assert.ok(rig);
      const probe = reconciler(rig.options.rpc, manager.resolveOpening, []);
      return probe(paths, [row], {}, signal);
    },
  });
  t.after(manager.close);
  return {
    manager,
    pool,
    paths,
    id,
    balance,
    other: f.b.terms,
    run: (signal: AbortSignal) =>
      manager.reconcileNow(opening ? id : undefined, signal),
  };
}

function suspend(
  t: TestContext,
  pool: BatchBuyerPool,
  paths: BatchPoolPaths,
  child: string,
  phase: string,
) {
  const paused = barrier();
  const resolving = batchDeferred<void>();
  const completed = batchDeferred<void>();
  const original = pool.resolve;
  let active = false;
  let published = 0;
  let done = false;
  const calls = t.mock.method(
    pool,
    'resolve',
    async (...args: Parameters<typeof original>) => {
      active = true;
      const work = original(...args);
      resolving.resolve();
      try {
        return await work;
      } finally {
        done = true;
        completed.resolve();
      }
    },
  );
  const open = filesystem.open;
  t.mock.method(
    filesystem,
    'open',
    async (...args: Parameters<typeof open>) => {
      if (active && phase === 'child' && args[0] === child) await paused.wait();
      return open(...args);
    },
  );
  const lstat = filesystem.lstat;
  t.mock.method(
    filesystem,
    'lstat',
    async (...args: Parameters<typeof lstat>) => {
      if (active && phase === 'lock' && args[0] === paths.lock)
        await paused.wait();
      return lstat(...args);
    },
  );
  const rename = filesystem.rename;
  t.mock.method(
    filesystem,
    'rename',
    async (...args: Parameters<typeof rename>) => {
      if (args[1] === paths.state) {
        published++;
        if (phase === 'write') await paused.wait();
      }
      return rename(...args);
    },
  );
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  return {
    paused,
    resolving: resolving.promise,
    completed: completed.promise,
    done: () => done,
    published: () => published,
    calls: () => calls.mock.callCount(),
  };
}

for (const opening of [false, true]) {
  for (const phase of ['queue', 'child', 'lock', 'write']) {
    void test(`${opening ? 'targeted opening release' : 'Billing credit'} cancels before publication and drains an active write (${phase})`, async (t) => {
      const { manager, pool, id, paths, run, balance, other } = await fixture(
        t,
        opening,
      );
      const before = await readCatalog(paths);
      const budget = await pool.budget();
      const child = opening
        ? paths.legacy.state
        : batchPoolChannelPaths(paths, id).state;
      const monitor = suspend(t, pool, paths, child, phase);
      const blocking =
        phase === 'queue' ? pool.availableBalance!(other, t.signal) : undefined;
      if (blocking) await within(balance.entered);
      const stop = new AbortController();
      let finished = false;
      let timely = false;
      const result = run(stop.signal)
        .then(
          () => false,
          () => true,
        )
        .finally(() => {
          finished = true;
        });
      try {
        await within(monitor.resolving);
        if (!blocking) await within(monitor.paused.entered);
        stop.abort();
        if (phase === 'write') {
          await setImmediate();
          assert.equal(monitor.done(), false);
          assert.equal(finished, false);
        } else {
          timely = await within(
            Promise.all([result, monitor.completed]).then(
              ([cancelled]) => cancelled,
            ),
            750,
          ).catch(() => false);
          if (timely && !blocking)
            assert.deepEqual(await within(pool.budget(), 750), budget);
          if (timely && blocking)
            await within(
              manager.reconcileNow(other.sellerNodeId, t.signal),
              750,
            );
        }
      } finally {
        balance.resume();
        monitor.paused.resume();
        await blocking;
        await result;
      }
      const [row] = (await pool.list()).filter(
        (entry) => entry.terms.sellerNodeId === id,
      );
      assert.ok(row?.stored?.settled);
      if (opening) assert.equal(row.stored.openingReturned, true);
      if (phase !== 'write') {
        assert.deepEqual(
          { timely, publications: monitor.published() },
          { timely: true, publications: 0 },
        );
        assert.deepEqual(await readCatalog(paths), before);
        assert.deepEqual(await pool.budget(), budget);
        assert.equal(row.requestId, opening ? REQUEST_ID : null);
        assert.equal(row.uncertain, opening);
        assert.equal(row.refundedAtomic, '0');
        await run(t.signal);
      }
      await run(t.signal);
      const after = (await inspectBatchPool(paths)).find(
        (entry) => entry.terms.sellerNodeId === id,
      );
      assert.equal(after?.requestId, null);
      assert.equal(after.uncertain, false);
      assert.equal(after.refundedAtomic, row.stored.settlementRefundAtomic);
      assert.equal((await pool.budget()).committedAtomic, '0');
      assert.equal(monitor.published(), 1);
      assert.equal(monitor.calls(), phase === 'write' ? 1 : 2);
    });
  }
}

void test('cancelling a child read cannot mark a reserved preparation unfunded in memory', async (t) => {
  const f = await multisellerLoopback();
  t.after(f.close);
  const pool = await f.options.pool();
  const entry = await pool.allocate(f.a.terms);
  const id = entry.terms.sellerNodeId;
  const manager = createBuyerSessionPool({
    ...f.options,
    pool: async () => pool,
  });
  t.after(manager.close);
  const initial = await pool.budget();
  assert.equal(initial.committedAtomic, entry.terms.depositAtomic);
  const monitor = suspend(
    t,
    pool,
    f.paths,
    batchPoolChannelPaths(f.paths, id).state,
    'child',
  );
  const stop = new AbortController();
  const release = (signal: AbortSignal) =>
    manager.resolveOpening(id, entry.stored!.snapshot.channelId, null, signal);
  const result = release(stop.signal).catch(() => false);
  try {
    await within(monitor.paused.entered);
    stop.abort();
  } finally {
    monitor.paused.resume();
  }
  const released = await result;
  assert.deepEqual(await pool.budget(), initial);
  assert.equal(released, false);
  assert.equal(await release(t.signal), true);
  assert.equal((await pool.budget()).committedAtomic, '0');
  assert.equal(monitor.published(), 0);
});

void test('an observed settlement keeps its seller turn through catalog publication', async (t) => {
  const f = await multisellerLoopback();
  t.after(f.close);
  const pool = await f.options.pool();
  const manager = createBuyerSessionPool({
    ...f.options,
    pool: async () => pool,
  });
  t.after(manager.close);
  const offer = f.offers[0]!;
  await manager.execute(await offer.quote(1), offer.input, t.signal);
  await f.a.seller().close();
  const id = f.a.terms.sellerNodeId;
  const monitor = suspend(
    t,
    pool,
    f.paths,
    batchPoolChannelPaths(f.paths, id).state,
    'write',
  );
  const stop = new AbortController();
  let finished = false;
  const result = manager
    .reconcileNow(id, stop.signal)
    .catch(() => undefined)
    .finally(() => {
      finished = true;
    });
  try {
    await within(monitor.paused.entered);
    stop.abort();
    await setImmediate();
    assert.equal(finished, false);
  } finally {
    monitor.paused.resume();
    await result;
  }
  assert.equal(monitor.done(), true);
  assert.equal(monitor.published(), 1);
  assert.equal((await pool.budget()).committedAtomic, '0');
});

void test('cancelling behind another catalog reader leaves the store usable and the request held', async (t) => {
  const f = await multisellerLoopback();
  t.after(f.close);
  const pool = await f.options.pool();
  t.after(pool.dispose);
  const entry = await pool.allocate(f.a.terms);
  const id = entry.terms.sellerNodeId;
  await pool.begin(id, REQUEST_ID);
  const paused = barrier();
  const verified = batchDeferred<void>();
  const open = filesystem.open;
  const lstat = filesystem.lstat;
  t.mock.method(
    filesystem,
    'open',
    async (...args: Parameters<typeof open>) => {
      if (args[0] === f.paths.state) await paused.wait();
      return open(...args);
    },
  );
  t.mock.method(
    filesystem,
    'lstat',
    async (...args: Parameters<typeof lstat>) => {
      const result = await lstat(...args);
      if (args[0] === f.paths.lock) verified.resolve();
      return result;
    },
  );
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const reading = inspectBatchPool(f.paths);
  const stop = new AbortController();
  const resolve = (
    signal?: AbortSignal,
    channel = entry.stored!.snapshot.channelId,
  ) => pool.resolve(id, undefined, channel, REQUEST_ID, signal);
  try {
    await within(paused.entered);
    const result = resolve(stop.signal).catch(() => false);
    await within(verified.promise);
    await setImmediate();
    stop.abort();
    assert.equal(await within(result, 750), false);
  } finally {
    paused.resume();
    await reading;
  }
  const [row] = await inspectBatchPool(f.paths);
  assert.equal(row?.requestId, REQUEST_ID);
  assert.equal(row.uncertain, true);
  assert.equal(await resolve(t.signal, 'different-channel'), false);
  assert.equal(await resolve(), true);
  assert.equal(await resolve(), false);
  assert.equal((await pool.list())[0]?.requestId, null);
});
