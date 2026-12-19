import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-routing';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';
import { acquireProcessLock } from '@gyblos/runtime/private-file';

import { adoptedPool } from './support/adopted-pool';
import { batchDeferred } from './support/batch-deferred';
import { NOW, row } from './support/buyer-idle-rows';
import { multisellerLoopback } from './support/multiseller-session';

async function expiredPool(t: { after(run: () => Promise<void>): void }) {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const buyer = createBuyerSessionPool({
    ...f.options,
    policy: {
      ...f.options.policy,
      renewalBudgetAtomic: '30000',
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    },
  });
  t.after(buyer.close);
  const signal = new AbortController().signal;
  await buyer.execute(await f.offers[0]!.quote(1), f.offers[0]!.input, signal);
  const [row] = await inspectBatchPool(f.paths);
  assert.ok(row?.stored);
  return { f, buyer, signal, row };
}

void test('an expired channel the seller closed is recorded and its refund credited without a request', async (t) => {
  const { f, buyer, signal, row } = await expiredPool(t);
  f.a.time(row.terms.expiresAt + 1);
  await f.a.seller().close();
  await buyer.returnExpired(signal);
  const [after] = await inspectBatchPool(f.paths);
  assert.equal(after?.stored?.snapshot.state, SESSION_STATES.CLOSED);
  assert.equal(
    after?.refundedAtomic,
    String(
      BigInt(row.terms.depositAtomic) -
        BigInt(row.stored.snapshot.cumulativeAtomic),
    ),
  );
  assert.equal(after?.requestId, null);
  assert.equal(after?.uncertain, false);
});

void test('an expired channel the seller has not closed yet stays open and unblocked', async (t) => {
  const { f, buyer, signal, row } = await expiredPool(t);
  f.a.time(row.terms.expiresAt + 1);
  await buyer.returnExpired(signal);
  const [after] = await inspectBatchPool(f.paths);
  assert.equal(after?.stored?.snapshot.state, SESSION_STATES.OPEN);
  assert.equal(after?.refundedAtomic, '0');
  assert.equal(after?.uncertain, false);
  assert.equal(await buyer.unresolved(), false);
});

void test('an unexpired channel is never touched by the expiry check', async (t) => {
  const { f, buyer, signal } = await expiredPool(t);
  const observed = f.observations.get(f.a.terms.sellerNodeId) ?? 0;
  await buyer.returnExpired(signal);
  assert.equal(f.observations.get(f.a.terms.sellerNodeId) ?? 0, observed);
  const [after] = await inspectBatchPool(f.paths);
  assert.equal(after?.stored?.snapshot.state, SESSION_STATES.OPEN);
});

void test('an expired channel its seller leaves open is withdrawn by the buyer after the courtesy delay, with its journal released', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const calls: string[] = [];
  const buyer = createBuyerSessionPool({
    ...f.options,
    policy: {
      ...f.options.policy,
      renewalBudgetAtomic: '30000',
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    },
    withdrawExpired: async (entry) => {
      const lock = await acquireProcessLock(
        batchPoolChannelPaths(f.paths, entry.terms.sellerNodeId).lock,
      );
      await lock.release();
      calls.push(entry.terms.sellerNodeId);
      return undefined;
    },
  });
  t.after(buyer.close);
  const signal = new AbortController().signal;
  await buyer.execute(await f.offers[0]!.quote(1), f.offers[0]!.input, signal);
  const [row] = await inspectBatchPool(f.paths);
  assert.ok(row);
  f.a.time(row.terms.expiresAt + 1);
  await buyer.returnExpired(signal);
  assert.deepEqual(calls, []);
  f.a.time(row.terms.expiresAt + BATCH_SESSION_DEFAULTS.expiredWithdrawAfterMs);
  await buyer.returnExpired(signal);
  assert.deepEqual(calls, [f.a.terms.sellerNodeId]);
  const [after] = await inspectBatchPool(f.paths);
  assert.equal(after?.uncertain, false);
  assert.equal(after?.requestId, null);
});

void test('a failed withdrawal of an expired channel is reported in the withdraw phase', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const records: DiagnosticRecord[] = [];
  const buyer = createBuyerSessionPool({
    ...f.options,
    policy: {
      ...f.options.policy,
      renewalBudgetAtomic: '30000',
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    },
    diagnostics: (record) => records.push(record),
    withdrawExpired: async () => {
      throw new Error('synthetic withdraw failure');
    },
  });
  t.after(buyer.close);
  const signal = new AbortController().signal;
  await buyer.execute(await f.offers[0]!.quote(1), f.offers[0]!.input, signal);
  const [row] = await inspectBatchPool(f.paths);
  assert.ok(row);
  f.a.time(row.terms.expiresAt + BATCH_SESSION_DEFAULTS.expiredWithdrawAfterMs);
  await buyer.returnExpired(signal);
  assert.deepEqual(
    records.map(({ phase, code }) => ({ phase, code })),
    [{ phase: 'withdraw', code: 'EXPIRED_CHANNEL_WITHDRAW_FAILED' }],
  );
  assert.equal(JSON.stringify(records).includes('synthetic'), false);
});

async function stalledReconcilePool(
  t: { after(run: () => Promise<void>): void },
  records: DiagnosticRecord[],
  withdraw: (sellerNodeId: string) => Promise<void>,
) {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const buyer = createBuyerSessionPool({
    ...f.options,
    operationMs: 50,
    policy: {
      ...f.options.policy,
      renewalBudgetAtomic: '30000',
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    },
    diagnostics: (record) => records.push(record),
    withdrawExpired: async (entry) => {
      await withdraw(entry.terms.sellerNodeId);
      return undefined;
    },
  });
  t.after(buyer.close);
  const signal = new AbortController().signal;
  await buyer.execute(await f.offers[0]!.quote(1), f.offers[0]!.input, signal);
  const [row] = await inspectBatchPool(f.paths);
  assert.ok(row);
  f.stall(f.a.terms.sellerNodeId);
  return { f, buyer, signal, row };
}

void test('an expired channel whose seller reconcile throws is still withdrawn after the courtesy delay', async (t) => {
  const calls: string[] = [];
  const records: DiagnosticRecord[] = [];
  const { f, buyer, signal, row } = await stalledReconcilePool(
    t,
    records,
    async (id) => {
      calls.push(id);
    },
  );
  f.a.time(row.terms.expiresAt + BATCH_SESSION_DEFAULTS.expiredWithdrawAfterMs);
  await buyer.returnExpired(signal);
  assert.deepEqual(calls, [f.a.terms.sellerNodeId]);
  assert.deepEqual(
    records.map(({ phase, code }) => ({ phase, code })),
    [{ phase: 'reconcile', code: 'EXPIRED_CHANNEL_RECONCILE_FAILED' }],
  );
});

void test('an expired channel whose seller reconcile throws is not withdrawn before the courtesy delay', async (t) => {
  const calls: string[] = [];
  const records: DiagnosticRecord[] = [];
  const { f, buyer, signal, row } = await stalledReconcilePool(
    t,
    records,
    async (id) => {
      calls.push(id);
    },
  );
  f.a.time(
    row.terms.expiresAt + BATCH_SESSION_DEFAULTS.expiredWithdrawAfterMs - 1,
  );
  await buyer.returnExpired(signal);
  assert.deepEqual(calls, []);
  assert.deepEqual(
    records.map(({ phase, code }) => ({ phase, code })),
    [{ phase: 'reconcile', code: 'EXPIRED_CHANNEL_RECONCILE_FAILED' }],
  );
});

void test('a reconcile failure followed by a failed withdrawal reports both, reconcile first, without error text', async (t) => {
  const records: DiagnosticRecord[] = [];
  const { f, buyer, signal, row } = await stalledReconcilePool(
    t,
    records,
    async () => {
      throw new Error('synthetic withdraw failure');
    },
  );
  f.a.time(row.terms.expiresAt + BATCH_SESSION_DEFAULTS.expiredWithdrawAfterMs);
  await buyer.returnExpired(signal);
  assert.deepEqual(
    records.map(({ phase, code }) => ({ phase, code })),
    [
      { phase: 'reconcile', code: 'EXPIRED_CHANNEL_RECONCILE_FAILED' },
      { phase: 'withdraw', code: 'EXPIRED_CHANNEL_WITHDRAW_FAILED' },
    ],
  );
  assert.equal(JSON.stringify(records).includes('synthetic'), false);
});

async function waitUntil(condition: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline)
      assert.fail('the stalled seller reconcile never started');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

void test('an abort of the expiry check during a stalled reconcile ends it without a withdraw attempt', async (t) => {
  const calls: string[] = [];
  const records: DiagnosticRecord[] = [];
  const { f, buyer, row } = await stalledReconcilePool(
    t,
    records,
    async (id) => {
      calls.push(id);
    },
  );
  f.a.time(row.terms.expiresAt + BATCH_SESSION_DEFAULTS.expiredWithdrawAfterMs);
  const sellerId = f.a.terms.sellerNodeId;
  const observed = f.observations.get(sellerId) ?? 0;
  const controller = new AbortController();
  const expiring = buyer.returnExpired(controller.signal);
  await waitUntil(() => (f.observations.get(sellerId) ?? 0) > observed);
  controller.abort();
  await expiring;
  assert.deepEqual(calls, []);
  assert.deepEqual(
    records.map(({ phase, code }) => ({ phase, code })),
    [{ phase: 'reconcile', code: 'EXPIRED_CHANNEL_RECONCILE_FAILED' }],
  );
});

void test('an adopted single-slot channel the seller closed after expiry is recorded and its refund credited', async (t) => {
  const { f, buyer, signal } = await adoptedPool(t, []);
  await buyer.returnExpired(signal);
  f.a.time(f.a.terms.expiresAt + 1);
  await f.a.seller().close();
  await buyer.returnExpired(signal);
  const [after] = await inspectBatchPool(f.paths, { includeLegacy: true });
  assert.equal(after?.legacy, true);
  assert.equal(after?.stored?.snapshot.state, SESSION_STATES.CLOSED);
  assert.equal(
    after?.refundedAtomic,
    String(BigInt(f.a.terms.depositAtomic) - 40n),
  );
});

void test('an adopted single-slot channel its seller leaves open is withdrawn after the courtesy delay', async (t) => {
  const withdrawn: boolean[] = [];
  const { f, buyer, signal } = await adoptedPool(t, withdrawn);
  f.a.time(f.a.terms.expiresAt + BATCH_SESSION_DEFAULTS.expiredWithdrawAfterMs);
  await buyer.returnExpired(signal);
  assert.deepEqual(withdrawn, [true]);
});

void test('an adopted single-slot channel the seller closed leaves the pool once its refund is recorded', async (t) => {
  const { f, buyer, signal } = await adoptedPool(t, []);
  await buyer.returnExpired(signal);
  f.a.time(f.a.terms.expiresAt + 1);
  await f.a.seller().close();
  await buyer.returnExpired(signal);
  await buyer.reconcile(signal);
  const entries = await inspectBatchPool(f.paths, { includeLegacy: true });
  assert.deepEqual(
    entries.filter((row) => row.legacy),
    [],
  );
});

void test('the admission check before a paid request keeps an adopted single-slot channel the seller closed until a summary counts it', async (t) => {
  const { f, buyer, signal } = await adoptedPool(t, []);
  await buyer.returnExpired(signal);
  f.a.time(f.a.terms.expiresAt + 1);
  await f.a.seller().close();
  await buyer.returnExpired(signal);
  assert.equal(await buyer.unresolved(), false);
  assert.equal(
    (await inspectBatchPool(f.paths, { includeLegacy: true })).filter(
      (row) => row.legacy,
    ).length,
    1,
  );
  await buyer.reconcile(signal);
  const entries = await inspectBatchPool(f.paths, { includeLegacy: true });
  assert.deepEqual(
    entries.filter((row) => row.legacy),
    [],
  );
});

async function heldExpiry(t: { after(run: () => Promise<void>): void }) {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const started = batchDeferred<void>();
  const release = batchDeferred<void>();
  t.after(async () => release.resolve());
  const buyer = createBuyerSessionPool({
    ...f.options,
    policy: {
      ...f.options.policy,
      renewalBudgetAtomic: '30000',
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    },
    withdrawExpired: async () => {
      started.resolve();
      await release.promise;
      return undefined;
    },
  });
  t.after(buyer.close);
  const signal = new AbortController().signal;
  await buyer.execute(await f.offers[0]!.quote(1), f.offers[0]!.input, signal);
  const [row] = await inspectBatchPool(f.paths);
  assert.ok(row);
  f.a.time(row.terms.expiresAt + BATCH_SESSION_DEFAULTS.expiredWithdrawAfterMs);
  const expiring = buyer.returnExpired(signal);
  await started.promise;
  return { f, buyer, signal, release, expiring };
}

void test('a running expiry withdrawal makes a request to that seller wait as busy and settlement wait instead of failing', async (t) => {
  const { f, buyer, signal, release, expiring } = await heldExpiry(t);
  const quote = await f.offers[0]!.quote(2);
  const request = await Promise.allSettled([
    buyer.execute(quote, f.offers[0]!.input, signal),
  ]);
  const settling = Promise.allSettled([buyer.settle(signal)]);
  release.resolve();
  await expiring;
  const [settled] = await settling;
  assert.equal(settled?.status, 'fulfilled');
  assert.equal(request[0]?.status, 'rejected');
  assert.ok(
    request[0]?.status === 'rejected' &&
      request[0].reason instanceof UnsentSellerBusyError,
  );
});

void test('settlement waiting for a running expiry ends at its own deadline and does not refuse other sellers', async (t) => {
  const { f, buyer, signal, release, expiring } = await heldExpiry(t);
  const held = setTimeout(() => release.resolve(), 1500);
  t.after(() => clearTimeout(held));
  const started = Date.now();
  const settling = Promise.allSettled([buyer.settle(AbortSignal.timeout(200))]);
  const other = await Promise.allSettled([
    buyer.execute(await f.offers[1]!.quote(2), f.offers[1]!.input, signal),
  ]);
  const [settled] = await settling;
  assert.equal(settled?.status, 'rejected');
  assert.ok(Date.now() - started < 1000);
  assert.ok(
    !(
      other[0]?.status === 'rejected' &&
      (other[0].reason instanceof UnsentSellerBusyError ||
        (other[0].reason as { code?: unknown }).code ===
          SESSION_CODES.UNVERIFIED)
    ),
  );
  release.resolve();
  await expiring;
  await buyer.settle(signal);
});

void test('an idle seller close is credited before expiry without contacting the seller again', async (t) => {
  const { f, buyer, signal, row } = await expiredPool(t);
  f.a.time(f.a.now() + BATCH_SESSION_DEFAULTS.idleMs);
  assert.ok(f.a.now() < row.terms.expiresAt);
  await f.a.seller().close();
  await buyer.returnExpired(signal);
  const [after] = await inspectBatchPool(f.paths);
  assert.equal(after?.stored?.snapshot.state, SESSION_STATES.CLOSED);
  assert.equal(
    after.refundedAtomic,
    String(
      BigInt(row.terms.depositAtomic) -
        BigInt(row.stored.snapshot.cumulativeAtomic),
    ),
  );
});

void test('opening passes cap work, rotate sellers and back off an unproven generation', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const entries = Array.from({ length: 6 }, (_, i) =>
    row(String(i), { openingPending: true, cumulative: '0' }),
  );
  const checked: string[] = [];
  let now = NOW;
  const buyer = createBuyerSessionPool({
    ...f.options,
    now: () => now,
    inspect: async () => entries,
    probeOpening: async (entry) => {
      checked.push(entry.terms.sellerNodeId);
      return false;
    },
  });
  t.after(buyer.close);
  const signal = new AbortController().signal;
  await buyer.returnExpired(signal);
  assert.deepEqual(checked, ['0', '1', '2', '3']);
  now += BATCH_SESSION_DEFAULTS.expiredCheckMs;
  await buyer.returnExpired(signal);
  assert.deepEqual(checked, ['0', '1', '2', '3', '4', '5']);
  now += BATCH_SESSION_DEFAULTS.expiredCheckMs;
  await buyer.returnExpired(signal);
  assert.deepEqual(checked.slice(6), ['0', '1', '2', '3']);
});
