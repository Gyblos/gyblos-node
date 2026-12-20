import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkDesktopPool } from '@gyblos/buyer/session-requirements';
import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
} from '@gyblos/config/home-payments';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  createBatchBuyer,
  inspectBatchPool,
  openBatchBuyerPool,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchDeferred } from './support/batch-deferred';
import { sessionRig } from './support/batch-session';
import { multisellerLoopback } from './support/multiseller-session';
import { closedSlots, journalHash } from './support/pool-slots';

void test('Billing credits only four of five interrupted refunds in one pass', async (t) => {
  const { f, fill } = await closedSlots(t, '100000');
  const ids = await fill(5, { refundedAtomic: '0' });
  const manager = createBuyerSessionPool(f.options);
  t.after(manager.close);
  const credited = async () =>
    (await inspectBatchPool(f.paths)).filter(
      (row) =>
        ids.includes(row.terms.sellerNodeId) && row.refundedAtomic !== '0',
    ).length;
  assert.equal(await credited(), 0);
  await checkDesktopPool(manager, () => false);
  assert.equal(await credited(), 4);
  await checkDesktopPool(manager, () => false);
  assert.equal(await credited(), 5);
});

void test('Billing leaves an unsigned pending bill and its request lock untouched', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const { a } = f;
  const id = a.terms.sellerNodeId;
  const pool = await f.options.pool();
  await pool.allocate(a.terms);
  const pending = a.request(3);
  await pool.begin(id, pending.requestId);
  const buyer = await createBatchBuyer({
    ...a.buyerOptions,
    paths: batchPoolChannelPaths(f.paths, id),
  });
  await a.seller().open(await buyer.open());
  await buyer.begin(pending);
  await a.seller().reserve(pending, a.terms.buyerNodeId);
  const bill = await a.seller().finish(pending.requestId, '10');
  const payer = a.buyerOptions.payer;
  const signer = {
    ...payer,
    signMessages: async () => {
      throw new Error('interrupted before signing');
    },
  };
  await buyer.dispose();
  const interrupted = await createBatchBuyer({
    ...a.buyerOptions,
    payer: signer,
    paths: batchPoolChannelPaths(f.paths, id),
  });
  await assert.rejects(interrupted.approve(bill, '10'), {
    code: SESSION_CODES.UNAVAILABLE,
  });
  await interrupted.dispose();
  await pool.dispose();
  const [before] = await inspectBatchPool(f.paths);
  assert.ok(before?.stored?.recoverable && before.uncertain);
  const hash = await journalHash(f.paths, id);
  const calls = [...a.calls];
  let withdrawals = 0;
  const manager = createBuyerSessionPool({
    ...f.options,
    withdrawExpired: async () => {
      withdrawals++;
      return undefined;
    },
  });
  t.after(manager.close);
  const result = await checkDesktopPool(manager, () => false).then(
    () => undefined,
    (error: unknown) => error,
  );
  assert.equal(f.prepared(), 0);
  assert.ok(result instanceof Error);
  assert.equal(Reflect.get(result, 'code'), SESSION_CODES.UNVERIFIED);
  assert.equal(withdrawals, 0);
  assert.deepEqual(a.calls, calls);
  assert.equal(await journalHash(f.paths, id), hash);
  assert.deepEqual(await inspectBatchPool(f.paths), [before]);
});

for (const seller of ['a', 'b', undefined]) {
  void test(`manual review reports busy for ${seller ?? 'Billing'} while another pass owns the turn`, async (t) => {
    const f = await multisellerLoopback(null);
    t.after(f.close);
    const started = batchDeferred<void>();
    const resume = batchDeferred<void>();
    let reads = 0;
    const manager = createBuyerSessionPool({
      ...f.options,
      inspect: async () => {
        reads++;
        started.resolve();
        await resume.promise;
        return [];
      },
    });
    t.after(manager.close);
    const active = manager.reconcileNow('a', t.signal);
    await started.promise;
    try {
      await assert.rejects(manager.reconcileNow(seller, t.signal), {
        code: SESSION_CODES.BUSY,
      });
      const cancelled = AbortSignal.abort();
      await assert.rejects(manager.reconcileNow(seller, cancelled), {
        name: 'AbortError',
      });
      assert.equal(reads, 1);
    } finally {
      resume.resolve();
      await active;
    }
    await manager.reconcileNow(seller, t.signal);
    assert.ok(reads > 1);
  });
}

void test('cancelling the passive Billing reread releases the turn without a late recovery', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const stop = new AbortController();
  const resume = batchDeferred<void>();
  let reads = 0;
  const manager = createBuyerSessionPool({
    ...f.options,
    inspect: async () => {
      if (++reads === 2) {
        stop.abort();
        await resume.promise;
      }
      return [];
    },
  });
  t.after(manager.close);
  try {
    await assert.rejects(manager.reconcileNow(undefined, stop.signal), {
      name: 'AbortError',
    });
  } finally {
    resume.resolve();
  }
  await manager.reconcileNow('a', t.signal);
  assert.equal(reads, 3);
});

void test('a settled legacy row cannot mask an unresolved request in the passive Billing read', async (t) => {
  const rig = await sessionRig();
  t.after(rig.dispose);
  const f = await multisellerLoopback(null);
  t.after(f.close);
  await rig.open();
  await rig.serve(1, '40');
  const paths = batchPoolPathsIn({ GYBLOS_HOME: rig.root });
  const pool = await openBatchBuyerPool({
    paths,
    now: rig.now,
    backend: async () => assert.fail('Unexpected backend'),
  });
  t.after(pool.dispose);
  await pool.begin(rig.terms.sellerNodeId, rig.request(2).requestId);
  await rig.seller().close();
  await rig.buyer.reconcile(rig.sellerOptions.observe);
  const before = await pool.list();
  assert.ok(
    before[0]?.legacy && before[0].uncertain && before[0].stored?.settled,
  );
  const manager = createBuyerSessionPool({
    ...f.options,
    inspect: pool.list,
    pool: async () => pool,
  });
  t.after(manager.close);
  await assert.rejects(
    checkDesktopPool(manager, () => false),
    { code: SESSION_CODES.UNVERIFIED },
  );
  assert.deepEqual(await pool.list(), before);
});

for (const cancel of [false, true]) {
  void test(`a seller check waits for startup within its own deadline (cancel=${cancel})`, async (t) => {
    const f = await multisellerLoopback(null);
    t.after(f.close);
    const started = batchDeferred<void>();
    const resume = batchDeferred<void>();
    let reads = 0;
    const manager = createBuyerSessionPool({
      ...f.options,
      inspect: async () => {
        if (++reads === 1) {
          started.resolve();
          await resume.promise;
        }
        return [];
      },
    });
    t.after(manager.close);
    const startup = manager.returnExpired(t.signal);
    await started.promise;
    const stop = new AbortController();
    const manual = manager.reconcileNow('a', stop.signal);
    try {
      if (cancel) {
        stop.abort();
        await assert.rejects(manual, { name: 'AbortError' });
      }
      assert.equal(reads, 1);
    } finally {
      resume.resolve();
      await startup;
    }
    if (!cancel) await manual;
    assert.equal(reads, cancel ? 1 : 2);
  });
}

void test('Billing releases a stale block after the catch resolves an accepted request in the same pool', async (t) => {
  const f = await multisellerLoopback();
  t.after(f.close);
  const pool = await f.options.pool();
  const failure = new Error('Interrupted catalog resolution');
  const resolve = t.mock.method(pool, 'resolve');
  resolve.mock.mockImplementationOnce(async () => {
    throw failure;
  });
  const manager = createBuyerSessionPool({
    ...f.options,
    pool: async () => pool,
  });
  t.after(manager.close);
  const offer = f.offers[0]!;
  await assert.rejects(
    manager.execute(await offer.quote(1), offer.input, t.signal),
    failure,
  );
  assert.equal(resolve.mock.callCount(), 2);
  assert.equal(await resolve.mock.calls[1]!.result, true);
  const [entry] = await inspectBatchPool(f.paths);
  assert.ok(entry);
  assert.equal(entry.requestId, null);
  assert.equal(entry.uncertain, false);
  assert.equal(entry.stored?.pending, false);
  assert.throws(manager.checkBeforeExternalExecution, {
    code: SESSION_CODES.UNVERIFIED,
  });
  const hash = await journalHash(f.paths, f.a.terms.sellerNodeId);
  const calls = [...f.a.calls];
  await checkDesktopPool(manager, () => false);
  manager.checkBeforeExternalExecution();
  assert.equal(await journalHash(f.paths, f.a.terms.sellerNodeId), hash);
  assert.deepEqual(f.a.calls, calls);
  assert.equal(offer.generations(), 1);
  assert.equal(resolve.mock.callCount(), 2);
});

for (const race of ['revision', 'lease', 'external', 'keys', 'cancel']) {
  void test(`Billing retains the admission block during a concurrent change (${race})`, async (t) => {
    const f = await multisellerLoopback();
    t.after(f.close);
    const started = batchDeferred<void>();
    const resume = batchDeferred<void>();
    const stop = new AbortController();
    const releaseLease = batchDeferred<void>();
    let external = true;
    let keys = false;
    let reads = 0;
    const manager = createBuyerSessionPool({
      ...f.options,
      inspect: async () => {
        if (++reads === (race === 'revision' ? 1 : 2)) {
          started.resolve();
          await resume.promise;
        }
        return [];
      },
      keysBlocked: async () => keys,
      unresolved: async () => external,
      verify: async () => {
        await releaseLease.promise;
        throw new Error('Synthetic refusal');
      },
    });
    t.after(manager.close);
    assert.equal(await manager.unresolved(), true);
    external = race === 'external';
    keys = race === 'keys';
    const review = manager.reconcileNow(undefined, stop.signal);
    let execution: Promise<void> | undefined;
    try {
      await started.promise;
      if (race === 'revision') {
        external = true;
        assert.equal(await manager.unresolved(), true);
        external = false;
      }
      if (race === 'lease') {
        const offer = f.offers[0]!;
        execution = assert.rejects(
          manager.execute(await offer.quote(1), offer.input, t.signal),
          /Synthetic refusal/,
        );
      }
      if (race === 'cancel') stop.abort();
    } finally {
      resume.resolve();
    }
    try {
      await assert.rejects(
        review,
        race === 'cancel'
          ? { name: 'AbortError' }
          : { code: SESSION_CODES.UNVERIFIED },
      );
    } finally {
      releaseLease.resolve();
      await execution;
    }
    assert.throws(manager.checkBeforeExternalExecution, {
      code: SESSION_CODES.UNVERIFIED,
    });
    external = false;
    keys = false;
    await checkDesktopPool(manager, () => false);
    manager.checkBeforeExternalExecution();
  });
}

void test('Billing observes a finalized seller close after approval without a delivery acknowledgement', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const { a } = f;
  const id = a.terms.sellerNodeId;
  const pool = await f.options.pool();
  await pool.allocate(a.terms);
  const pending = a.request(3);
  await pool.begin(id, pending.requestId);
  const buyer = await createBatchBuyer({
    ...a.buyerOptions,
    paths: batchPoolChannelPaths(f.paths, id),
  });
  await a.seller().open(await buyer.open());
  await buyer.begin(pending);
  await a.seller().reserve(pending, a.terms.buyerNodeId);
  const bill = await a.seller().finish(pending.requestId, '100');
  const voucher = await buyer.approve(bill, '100');
  await a.seller().accept(bill, voucher, a.terms.buyerNodeId);
  await buyer.dispose();
  await pool.dispose();
  a.time(a.terms.expiresAt);
  const settlement = await a.seller().close();
  const calls = [...a.calls];
  a.confirmed(false);
  const manager = createBuyerSessionPool(f.options);
  t.after(manager.close);
  await assert.rejects(
    checkDesktopPool(manager, () => false),
    { code: SESSION_CODES.UNVERIFIED },
  );
  assert.equal(
    (await inspectBatchPool(f.paths))[0]?.requestId,
    pending.requestId,
  );
  a.confirmed(true);
  await checkDesktopPool(manager, () => false);
  const [after] = await inspectBatchPool(f.paths);
  assert.equal(after?.requestId, null);
  assert.equal(after.uncertain, false);
  assert.equal(after.refundedAtomic, settlement.refundedAtomic);
  assert.equal(after.stored?.settled, true);
  assert.deepEqual(a.calls, calls);
});
