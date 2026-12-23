import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';

import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';

import { batchDeferred } from './batch-deferred';
import { multisellerLoopback } from './multiseller-session';

type BatchClientOptions = Parameters<
  typeof createBuyerSessionPool
>[0]['transport'];

export async function exhaustedPool(
  t: { after(run: () => Promise<void>): void },
  renewalBudgetAtomic: string,
  both = false,
  renewalDeposit = '10000',
  renewalMs = 0,
  transport?: BatchClientOptions,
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
      ...(transport && { transport }),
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
  const ask = async (index = 2, signal = AbortSignal.timeout(10_000)) =>
    host.execute(
      await offer.quote(index, { maxAtomic: '9980' }),
      offer.input,
      signal,
    );
  return { f, offer, first, ask, host: () => host };
}

export async function slowClose(
  t: TestContext,
  transport?: BatchClientOptions,
) {
  const started = batchDeferred<void>();
  const landed = batchDeferred<void>();
  const closed = batchDeferred<void>();
  const pool = await exhaustedPool(
    {
      after: (run) =>
        t.after(() => {
          landed.resolve();
          return run();
        }),
    },
    '20000',
    false,
    '10000',
    0,
    transport,
  );
  const seller = pool.f.a.seller();
  const settle = seller.close.bind(seller);
  t.mock.method(seller, 'close', async () => {
    started.resolve();
    await landed.promise;
    return settle().finally(closed.resolve);
  });
  const land = async () => {
    landed.resolve();
    await closed.promise;
    await pool.f.settled();
  };
  return { ...pool, started: started.promise, land };
}
