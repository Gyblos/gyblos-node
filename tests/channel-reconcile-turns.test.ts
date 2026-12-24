import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchDeferred } from './support/batch-deferred';
import { multisellerLoopback } from './support/multiseller-session';

for (const seller of ['a', 'b', undefined])
  void test(`manual review waits its turn for ${seller ?? 'Billing'} while another review owns it`, async (t) => {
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
    const waiting = manager.reconcileNow(seller, t.signal);
    try {
      const stop = new AbortController();
      const cancelled = manager.reconcileNow(seller, stop.signal);
      stop.abort();
      await assert.rejects(cancelled, { name: 'AbortError' });
      assert.equal(reads, 1);
    } finally {
      resume.resolve();
      await active;
    }
    await waiting;
    assert.ok(reads > 1);
  });

void test('a manual review whose turn does not come within its deadline reports busy', async (t) => {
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
  const startup = manager.returnExpired(t.signal);
  await started.promise;
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', (ms: number) =>
    timeout(ms === BATCH_SESSION_DEFAULTS.openingProbeMs ? 20 : ms),
  );
  try {
    await assert.rejects(manager.reconcileNow('a', t.signal), {
      code: SESSION_CODES.BUSY,
    });
    assert.equal(reads, 1);
  } finally {
    resume.resolve();
    await startup;
  }
});
