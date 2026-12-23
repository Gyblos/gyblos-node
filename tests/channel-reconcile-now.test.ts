import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import { reconciledEligibility } from '@gyblos/buyer/channel-observer';
import { checkDesktopPool } from '@gyblos/buyer/session-requirements';
import { NO_SPENDING_CAP_ATOMIC } from '@gyblos/config/batch-session';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  BATCH_CHANNEL_STATUS,
  inspectBatchPool,
} from '@gyblos/payments-upto/batch-session';
import { BUYER_KEY_CODES } from '@gyblos/protocol/buyer-api-keys';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { batchDeferred } from './support/batch-deferred';
import { sessionRig } from './support/batch-session';
import { row } from './support/buyer-idle-rows';
import { multisellerLoopback } from './support/multiseller-session';

void test('a seller check bypasses timer backoff without touching peers or withdrawing', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const seen: string[] = [];
  let blocked = false;
  const manager = createBuyerSessionPool({
    ...f.options,
    inspect: async () => [
      row('a', { openingPending: true, cumulative: '0' }),
      row('b', { openingPending: true, cumulative: '0' }),
      row('c', { openingPending: true, uncertain: true }),
      row('d', { openingPending: true, requestId: 'busy' }),
      row('e', { state: SESSION_STATES.CLOSING }),
    ],
    keysBlocked: async () => blocked,
    probeOpening: async (entry) => {
      seen.push(entry.terms.sellerNodeId);
      return false;
    },
    withdrawExpired: async () => {
      seen.push('withdraw');
      return undefined;
    },
  });
  t.after(manager.close);
  for (const id of ['b', 'b', 'c', 'd', 'e'])
    await manager.reconcileNow(id, t.signal);
  blocked = true;
  await manager.reconcileNow('a', t.signal);
  assert.deepEqual(seen, ['b', 'b']);
});

void test('a seller check observes a recently used channel without waiting for expiry', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const manager = createBuyerSessionPool(f.options);
  t.after(manager.close);
  const offer = f.offers[0]!;
  await manager.execute(await offer.quote(1), offer.input, t.signal);
  const settled = await f.a.seller().close();
  await manager.reconcileNow(f.a.terms.sellerNodeId, t.signal);
  const [entry] = await inspectBatchPool(f.paths);
  assert.equal(entry?.stored?.snapshot.state, SESSION_STATES.CLOSED);
  assert.equal(entry?.refundedAtomic, settled.refundedAtomic);
  const {
    buyer: payer,
    mint,
    network,
    owner,
    sellerNodeId: nodeId,
    depositAtomic,
  } = f.a.terms;
  for (const replacementAuthorized of [false, true, undefined]) {
    const status = await paidChannelEligibility(
      { GYBLOS_HOME: join(f.a.root, 'multi') },
      {
        payer,
        mint,
        network,
        owner,
        nodeId,
        ...(replacementAuthorized === undefined
          ? { picker: true }
          : { replacementAuthorized }),
        renewalPolicy: {
          depositAtomic,
          renewalBudgetAtomic: NO_SPENDING_CAP_ATOMIC,
        },
      },
      f.a.now,
      async () => assert.fail('A reconciled close needs no extra lookup'),
      t.signal,
    );
    assert.equal(
      status.blocker,
      replacementAuthorized === false ? SESSION_CODES.CLOSED : null,
    );
  }
});

void test('two seller checks at once both finish, one after the other', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const started = batchDeferred<void>();
  const resume = batchDeferred<void>();
  const seen: string[] = [];
  let running = 0;
  const manager = createBuyerSessionPool({
    ...f.options,
    inspect: async () => [
      row('a', { openingPending: true, cumulative: '0' }),
      row('b', { openingPending: true, cumulative: '0' }),
    ],
    probeOpening: async (entry) => {
      assert.equal(++running, 1);
      seen.push(entry.terms.sellerNodeId);
      started.resolve();
      await resume.promise;
      running--;
      return false;
    },
  });
  t.after(manager.close);
  const first = manager.reconcileNow('a', t.signal);
  await started.promise;
  const others = ['b', 'a'].map((id) => manager.reconcileNow(id, t.signal));
  const settled = Promise.allSettled([first, ...others]);
  await delay(20);
  assert.deepEqual(seen, ['a']);
  resume.resolve();
  assert.deepEqual(
    (await settled).map((result) => result.status),
    ['fulfilled', 'fulfilled', 'fulfilled'],
  );
  assert.deepEqual(seen, ['a', 'b', 'a']);
});

void test('Billing checks openings through the same job and skips uncertain rows', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const seen: string[] = [];
  const manager = createBuyerSessionPool({
    ...f.options,
    inspect: async () => [
      row('a', { openingPending: true, cumulative: '0' }),
      row('b', { openingPending: true, uncertain: true }),
    ],
    probeOpening: async (entry) => {
      seen.push(entry.terms.sellerNodeId);
      return false;
    },
  });
  t.after(manager.close);
  await assert.rejects(
    checkDesktopPool(manager, () => false),
    { code: SESSION_CODES.UNVERIFIED },
  );
  assert.deepEqual(seen, ['a']);
});

void test('a cancelled check releases its turn without resuming a suspended catalog', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const started = batchDeferred<void>();
  const resume = batchDeferred<void>();
  const stop = new AbortController();
  const seen: string[] = [];
  let suspend = true;
  const manager = createBuyerSessionPool({
    ...f.options,
    inspect: async () => {
      if (suspend) {
        started.resolve();
        await resume.promise;
      }
      return [row('a', { openingPending: true, cumulative: '0' })];
    },
    probeOpening: async () => {
      seen.push('probe');
      return false;
    },
  });
  t.after(manager.close);
  const first = manager.reconcileNow('a', stop.signal);
  await started.promise;
  stop.abort();
  await assert.rejects(first);
  suspend = false;
  await manager.reconcileNow('a', t.signal);
  resume.resolve();
  await manager.close();
  assert.deepEqual(seen, ['probe']);
});

void test('seller eligibility uses the row written by the status check and respects blocked keys', async (t) => {
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.open();
  await rig.serve(1, '40');
  await rig.seller().close();
  const {
    buyer: payer,
    network,
    mint,
    sellerNodeId: nodeId,
    owner,
  } = rig.terms;
  const checked: string[] = [];
  let observed = 0;
  const check = (blocked: boolean) =>
    reconciledEligibility(
      { GYBLOS_HOME: rig.root },
      { payer, network, mint, nodeId, owner },
      rig.now,
      async () => {
        observed++;
        return SESSION_STATES.OPEN;
      },
      t.signal,
      {
        async reconcileNow(seller: string) {
          checked.push(seller);
          await rig.buyer.reconcile(rig.sellerOptions.observe);
        },
      },
      async () => blocked,
    );
  assert.equal((await check(true)).blocker, BUYER_KEY_CODES.REVIEW);
  assert.deepEqual(checked, []);
  const result = await check(false);
  assert.deepEqual(checked, [nodeId]);
  assert.equal(observed, 0);
  assert.equal(result.channelRemainingAtomic, null);
});

for (const [status, expected] of [
  [SESSION_STATES.CLOSED, SESSION_CODES.CLOSED],
  [BATCH_CHANNEL_STATUS.ADVANCED, SESSION_CODES.EXPIRED],
  [undefined, SESSION_CODES.STATUS_UNKNOWN],
] as const) {
  void test(`expired eligibility checks finalized evidence before reporting ${status ?? 'unknown'}`, async (t) => {
    const rig = await sessionRig();
    t.after(rig.dispose);
    await rig.open();
    await rig.serve(1, '40');
    rig.time(rig.terms.expiresAt);
    const {
      buyer: payer,
      network,
      mint,
      sellerNodeId: nodeId,
      owner,
    } = rig.terms;
    const result = await paidChannelEligibility(
      { GYBLOS_HOME: rig.root },
      { payer, network, mint, nodeId, owner },
      rig.now,
      async () => {
        if (!status) throw new Error('synthetic read failure');
        return status;
      },
      t.signal,
    );
    assert.equal(result.blocker, expected);
  });
}

void test('a seller check propagates cancellation to a suspended receipt reader', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const pool = await f.options.pool();
  const stop = new AbortController();
  const started = batchDeferred<void>();
  const pending = batchDeferred<void>();
  let checking = false;
  let observed: AbortSignal | undefined;
  const manager = createBuyerSessionPool({
    ...f.options,
    pool: async () => ({
      ...pool,
      async backend(id) {
        const backend = await pool.backend(id);
        return {
          ...backend,
          async observe(channelId: string, signal?: AbortSignal) {
            if (!checking) return backend.observe(channelId);
            observed = signal;
            started.resolve();
            await pending.promise;
            return undefined;
          },
        };
      },
    }),
  });
  t.after(manager.close);
  const offer = f.offers[0]!;
  await manager.execute(await offer.quote(1), offer.input, t.signal);
  checking = true;
  const request = manager.reconcileNow(f.a.terms.sellerNodeId, stop.signal);
  await started.promise;
  stop.abort();
  await assert.rejects(request);
  pending.resolve();
  assert.equal(observed?.aborted, true);
  const [entry] = await inspectBatchPool(f.paths);
  assert.equal(entry?.refundedAtomic, '0');
});
