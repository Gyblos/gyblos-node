import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay, setImmediate } from 'node:timers/promises';

import { reconciledEligibility } from '@gyblos/buyer/channel-observer';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { WITHDRAW_STEPS } from '@gyblos/node/buyer-withdraw';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { markedLandedRig } from './support/batch-absence';
import { batchDeferred } from './support/batch-deferred';
import { row } from './support/buyer-idle-rows';
import { multisellerLoopback } from './support/multiseller-session';
import { heldPool, reconciler, REQUEST_ID } from './support/unsent-opening';

for (const phase of ['observed', 'recovered', 'timeout']) {
  void test(`a queued credit releases the pass and drops its callback on cancellation or timeout (${phase})`, async (t) => {
    const recovery = phase !== 'observed';
    const f = await multisellerLoopback(null);
    t.after(f.close);
    const pool = await f.options.pool();
    const blocked = batchDeferred<void>();
    const resume = batchDeferred<void>();
    const settled = batchDeferred<void>();
    const closing = row('closing', { state: SESSION_STATES.CLOSING });
    let hold = false;
    let checks = 0;
    const manager = createBuyerSessionPool({
      ...f.options,
      pool: async () => pool,
      ...(phase === 'timeout' && { operationMs: 50 }),
      inspect: async () => (recovery ? [closing] : f.options.inspect()),
      unresolved: async () => {
        if (!hold || ++checks === 1) return false;
        blocked.resolve();
        await resume.promise;
        return true;
      },
      withdrawExpired: async () => {
        const channelId = closing.stored!.snapshot.channelId;
        settled.resolve();
        return {
          step: WITHDRAW_STEPS.DISTRIBUTED,
          channelId,
          confirmed: true,
          transaction: 'synthetic',
          settlement: {
            channelId,
            chargedAtomic: '0',
            refundedAtomic: closing.terms.depositAtomic,
            transaction: 'synthetic',
          },
          retryAfterSeconds: null,
          failure: null,
          failurePhase: null,
        };
      },
    });
    t.after(manager.close);
    if (!recovery) {
      const offer = f.offers[0]!;
      await manager.execute(await offer.quote(1), offer.input, t.signal);
      await f.a.seller().close();
    }
    const resolve = t.mock.method(pool, 'resolve');
    hold = true;
    const other = f.offers[1]!;
    const queued = manager
      .prepare(await other.quote(2), t.signal)
      .catch(() => undefined);
    await blocked.promise;
    const stop = new AbortController();
    const pending = recovery
      ? manager.returnExpired(stop.signal)
      : manager.reconcileNow(f.a.terms.sellerNodeId, stop.signal);
    const outcome = pending.catch(() => undefined);
    try {
      if (recovery) await settled.promise;
      else {
        for (let i = 0; i < 100; i++) {
          if ((await pool.list())[0]?.stored?.settled) break;
          await delay(5);
        }
        assert.equal((await pool.list())[0]?.stored?.settled, true);
      }
      await setImmediate();
      if (phase !== 'timeout') stop.abort();
      assert.equal(
        await Promise.race([outcome.then(() => true), delay(750, false)]),
        true,
      );
      await manager.reconcileNow('another', t.signal);
    } finally {
      resume.resolve();
      await queued;
      await outcome;
    }
    await setImmediate();
    assert.equal(resolve.mock.callCount(), 0);
    if (!recovery) assert.equal((await pool.list())[0]?.refundedAtomic, '0');
  });
}

for (const request of [true, false]) {
  void test(`a seller check retries only the stored full return after a failed release and restart (request=${request})`, async (t) => {
    const rig = await markedLandedRig(t);
    const { financial } = rig;
    const { terms } = financial;
    const id = terms.sellerNodeId;
    const f = await multisellerLoopback(null);
    t.after(f.close);
    const initial = await heldPool(financial, Date.now());
    if (request) await initial.begin(id, REQUEST_ID);
    await financial.seller().close();
    let failed = 0;
    const reconcile = reconciler(
      rig.options.rpc,
      async () => {
        failed++;
        return false;
      },
      [],
    );
    const first = createBuyerSessionPool({
      ...f.options,
      pool: async () => initial,
      inspect: initial.list,
      probeOpening: (entry, signal) =>
        reconcile(rig.options.paths, [entry], {}, signal),
    });
    await first.reconcileNow(id, t.signal);
    await first.close();
    await initial.dispose();
    assert.equal(failed, 1);
    const held = await heldPool(financial, Date.now());
    t.after(held.dispose);
    const [before] = await held.list();
    assert.ok(before?.stored?.openingReturned);
    assert.equal(before.uncertain, true);
    assert.equal(before.requestId, request ? REQUEST_ID : null);
    assert.equal(before.refundedAtomic, request ? '0' : terms.depositAtomic);
    const sends = financial.vm.sends();
    const entered = batchDeferred<void>();
    const resume = batchDeferred<void>();
    const resolve = t.mock.method(held, 'resolve');
    const probe = t.mock.fn(async () => false);
    const observe = t.mock.fn(async () =>
      assert.fail('unexpected chain observation'),
    );
    const manager = createBuyerSessionPool({
      ...f.options,
      pool: async () => held,
      inspect: held.list,
      probeOpening: probe,
      verify: async () => {
        entered.resolve();
        await resume.promise;
        throw new Error('synthetic execution stopped');
      },
    });
    t.after(manager.close);
    const check = () =>
      reconciledEligibility(
        { GYBLOS_HOME: financial.root },
        {
          payer: terms.buyer,
          network: terms.network,
          mint: terms.mint,
          nodeId: id,
          owner: terms.owner,
          activeRequest: manager.ownsRequest,
        },
        Date.now,
        observe,
        t.signal,
        manager,
        async () => false,
      );
    const offer = f.offers[0]!;
    const quote = await offer.quote(1);
    assert.equal(quote.offer.nodeId, id);
    const active = manager.execute(quote, offer.input, t.signal);
    await entered.promise;
    try {
      await check();
      assert.equal(resolve.mock.callCount(), 0);
      assert.deepEqual(await held.list(), [before]);
    } finally {
      resume.resolve();
      await assert.rejects(active);
    }
    await check();
    const [after] = await held.list();
    assert.equal(after?.uncertain, false);
    assert.equal(after.requestId, null);
    assert.equal(after.refundedAtomic, terms.depositAtomic);
    assert.equal((await held.budget()).committedAtomic, '0');
    await check();
    assert.equal(resolve.mock.callCount(), 1);
    assert.equal(probe.mock.callCount(), 0);
    assert.equal(observe.mock.callCount(), 0);
    assert.equal(financial.vm.sends(), sends);
    assert.equal(rig.signs(), 0);
  });
}
