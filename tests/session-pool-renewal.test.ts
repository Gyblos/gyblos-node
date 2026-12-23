import assert from 'node:assert/strict';
import { test } from 'node:test';

import { UnopenedQuoteError } from '@gyblos/node/batch-buyer';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { CONTROL_LIMITS } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';

async function exhaustedPool(
  t: { after(run: () => Promise<void>): void },
  renewalBudgetAtomic: string,
  both = false,
  renewalDeposit = '10000',
  renewalMs = 0,
) {
  const f = await multisellerLoopback(renewalBudgetAtomic);
  t.after(f.close);
  const policy = (depositAtomic: string) => ({
    depositAtomic,
    lifetimeMs: f.options.policy.lifetimeMs,
    withdrawDelaySeconds: f.options.policy.withdrawDelaySeconds,
    whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    renewalBudgetAtomic,
  });
  const open = (depositAtomic: string) =>
    createBuyerSessionPool({
      ...f.options,
      pool: async () => {
        const pool = await f.options.pool();
        return {
          ...pool,
          backend: async (id) => ({
            ...(await pool.backend(id)),
            availableBalance: async () => '1000000',
          }),
          renew: async (...renewal) => {
            await pool.renew(...renewal);
            f.a.time(f.a.now() + renewalMs);
          },
        };
      },
      policy: policy(depositAtomic),
    });
  let host = open(f.options.policy.depositAtomic);
  t.after(() => host.close());
  const offer = f.offers[0]!;
  for (const each of both ? f.offers : [offer])
    await host.execute(
      await each.quote(1),
      each.input,
      AbortSignal.timeout(10_000),
    );
  if (renewalDeposit !== f.options.policy.depositAtomic) {
    await host.close();
    host = open(renewalDeposit);
  }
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

void test('the live limit refuses a renewal whose new deposit plus the other sellers live deposits exceeds it, before any deposit or catalog change', async (t) => {
  const { f, offer, ask } = await exhaustedPool(t, '20000', true, '10001');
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

void test('a question whose quote ends while the spent channel is closed and replaced asks for a new quote before it opens the next one', async (t) => {
  const { f, offer, ask } = await exhaustedPool(
    t,
    '20000',
    false,
    '10000',
    CONTROL_LIMITS.quoteLifetimeMs,
  );
  await assert.rejects(ask(), UnopenedQuoteError);
  assert.deepEqual(f.a.calls, ['deposit', 'refund']);
  assert.equal(offer.generations(), 1);
});
