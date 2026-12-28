import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { WITHDRAW_STEPS } from '@gyblos/node/buyer-withdraw';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { batchDeferred } from './support/batch-deferred';
import { NOW, row } from './support/buyer-idle-rows';
import { multisellerLoopback } from './support/multiseller-session';
import { observedSettlement } from './support/settlement-observation';

const openings = Array.from({ length: 5 }, (_, i) =>
  row(String(i), { openingPending: true, cumulative: '0' }),
);
void test('four retired channels consume no work slots ahead of a valid opening', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const seen: string[] = [];
  const buyer = createBuyerSessionPool({
    ...f.options,
    inspect: async () => openings,
    retired: (id) => id !== 'channel-4',
    probeOpening: async (entry) => {
      seen.push(entry.terms.sellerNodeId);
      return false;
    },
  });
  t.after(buyer.close);
  await buyer.returnExpired(t.signal);
  assert.deepEqual(seen, ['4']);
});

void test('when one opening consumes the deadline the next pass starts with its neighbor', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const seen: string[] = [];
  const stop = new AbortController();
  const buyer = createBuyerSessionPool({
    ...f.options,
    inspect: async () => openings,
    probeOpening: async (entry) => {
      seen.push(entry.terms.sellerNodeId);
      if (seen.length === 1) stop.abort();
      return false;
    },
  });
  t.after(buyer.close);
  await buyer.returnExpired(stop.signal);
  await buyer.returnExpired(t.signal);
  assert.deepEqual(seen, ['0', '1', '2', '3', '4']);
});

void test('an idle read crossing expiry cannot postpone the first expired observation', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const buyer = createBuyerSessionPool(f.options);
  t.after(buyer.close);
  const offer = f.offers[0]!;
  await buyer.execute(await offer.quote(1), offer.input, t.signal);
  const [entry] = await inspectBatchPool(f.paths);
  assert.ok(entry?.stored);
  const end = entry.terms.expiresAt;
  f.a.time(end - 1);
  let reads = 0;
  t.mock.method(f.a.sellerOptions, 'observe', async () => {
    reads++;
    f.a.time(end + 1);
    return undefined;
  });
  await buyer.returnExpired(t.signal);
  assert.equal(reads, 1);
  await buyer.returnExpired(t.signal);
  assert.equal(reads, 2);
});

for (const phase of ['inspect', 'keys'] as const) {
  void test(`the on-demand opening deadline includes ${phase} and ignores a late reply`, async (t) => {
    const f = await multisellerLoopback(null);
    t.after(f.close);
    const pool = await f.options.pool();
    const started = batchDeferred<void>();
    const release = batchDeferred<void>();
    const continued = batchDeferred<void>();
    const budget = new AbortController();
    const original = AbortSignal.timeout;
    let checking = false;
    let probes = 0;
    t.mock.method(AbortSignal, 'timeout', (ms: number) =>
      checking && ms === BATCH_SESSION_DEFAULTS.openingProbeMs
        ? budget.signal
        : original(ms),
    );
    async function stall() {
      started.resolve();
      await release.promise;
    }
    const buyer = createBuyerSessionPool({
      ...f.options,
      pool: async () => ({
        ...pool,
        spendableBalance: async () => {
          checking = true;
          return '0';
        },
        list: async () => {
          if (checking) continued.resolve();
          return pool.list();
        },
      }),
      inspect: async () => {
        if (!checking) return f.options.inspect();
        if (phase === 'inspect') await stall();
        return openings;
      },
      keysBlocked: async () => {
        if (phase === 'keys') await stall();
        return false;
      },
      probeOpening: async () => {
        probes++;
        return false;
      },
    });
    t.after(buyer.close);
    const offer = f.offers[0]!;
    const request = buyer.execute(await offer.quote(1), offer.input, t.signal);
    const finished = request.then(
      () => true,
      () => false,
    );
    await started.promise;
    budget.abort();
    const resumed = await Promise.race([
      continued.promise.then(() => true),
      delay(200, false, { ref: false }),
    ]);
    checking = false;
    release.resolve();
    assert.equal(await finished, true);
    assert.equal(probes, 0);
    assert.equal(resumed, true);
  });
}

void test('a recovery finishing after cancellation cannot credit the pool', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const stop = new AbortController();
  const pool = await f.options.pool();
  t.after(pool.dispose);
  const resolve = t.mock.method(pool, 'resolve', async () => true);
  const entry = row('closing', { state: SESSION_STATES.CLOSING });
  const channelId = entry.stored!.snapshot.channelId;
  const buyer = createBuyerSessionPool({
    ...f.options,
    inspect: async () => [entry],
    pool: async () => pool,
    now: () => NOW,
    withdrawExpired: async () => {
      stop.abort();
      return {
        step: WITHDRAW_STEPS.DISTRIBUTED,
        channelId,
        confirmed: true,
        transaction: 'synthetic',
        settlement: {
          channelId,
          chargedAtomic: '0',
          refundedAtomic: entry.terms.depositAtomic,
          transaction: 'synthetic',
        },
        retryAfterSeconds: null,
        failure: null,
        failurePhase: null,
      };
    },
  });
  t.after(buyer.close);
  await buyer.returnExpired(stop.signal);
  assert.equal(resolve.mock.callCount(), 0);
});

void test('cancellation while the receipt of the close is read cannot persist a buyer settlement', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const buyer = createBuyerSessionPool(f.options);
  t.after(buyer.close);
  const offer = f.offers[0]!;
  await buyer.execute(await offer.quote(1), offer.input, t.signal);
  const [entry] = await inspectBatchPool(f.paths);
  assert.ok(entry?.stored);
  f.a.time(entry.terms.expiresAt + 1);
  const settlement = await f.a.seller().close();
  const stop = new AbortController();
  t.mock.method(f.a.sellerOptions, 'observe', () =>
    observedSettlement(f.a.sellerOptions.paths, settlement, () => stop.abort()),
  );
  await buyer.returnExpired(stop.signal);
  await buyer.close();
  assert.equal(stop.signal.aborted, true);
  const [after] = await inspectBatchPool(f.paths);
  assert.equal(after?.stored?.snapshot.state, SESSION_STATES.OPEN);
  assert.equal(after.refundedAtomic, '0');
});
