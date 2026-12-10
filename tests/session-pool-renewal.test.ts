import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';

async function exhaustedPool(
  t: { after(run: () => Promise<void>): void },
  renewalBudgetAtomic: string,
  both = false,
) {
  const f = await multisellerLoopback(renewalBudgetAtomic);
  t.after(f.close);
  const host = createBuyerSessionPool({
    ...f.options,
    pool: async () => {
      const pool = await f.options.pool();
      return {
        ...pool,
        backend: async (id) => ({
          ...(await pool.backend(id)),
          availableBalance: async () => '1000000',
        }),
      };
    },
    policy: {
      depositAtomic: f.options.policy.depositAtomic,
      lifetimeMs: f.options.policy.lifetimeMs,
      withdrawDelaySeconds: f.options.policy.withdrawDelaySeconds,
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
      renewalBudgetAtomic,
    },
  });
  t.after(host.close);
  const offer = f.offers[0]!;
  for (const each of both ? f.offers : [offer])
    await host.execute(
      await each.quote(1),
      each.input,
      AbortSignal.timeout(10_000),
    );
  const [first] = (await inspectBatchPool(f.paths)).filter(
    (row) => row.terms.sellerNodeId === f.a.terms.sellerNodeId,
  );
  assert.ok(first?.stored?.snapshot.channelId);
  f.a.time(f.a.now() + 1);
  const ask = async () =>
    host.execute(
      await offer.quote(2, { maxAtomic: '9980' }),
      offer.input,
      AbortSignal.timeout(10_000),
    );
  return { f, offer, first, ask };
}

void test('the shared pool limit refuses a renewal before any deposit or catalog change', async (t) => {
  const { f, offer, ask } = await exhaustedPool(t, '20000', true);
  const before = await inspectBatchPool(f.paths);
  const calls = [...f.a.calls];
  await assert.rejects(ask(), { code: SESSION_CODES.LIMIT });
  assert.deepEqual(f.a.calls, calls);
  assert.equal(offer.generations(), 1);
  const after = await inspectBatchPool(f.paths);
  assert.deepEqual(
    after.map((row) => row.terms),
    before.map((row) => row.terms),
  );
  assert.deepEqual(
    after.map((row) => [row.requestId, row.uncertain]),
    before.map(() => [null, false]),
  );
});
