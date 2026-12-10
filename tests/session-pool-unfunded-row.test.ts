import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { poolWalletFunding } from '@gyblos/node/buyer-wallet-check';
import type { BatchPoolOptions } from '@gyblos/payments-upto/batch-session';

import { multisellerLoopback } from './support/multiseller-session';

async function failingFirstOpening(
  t: { after(run: () => Promise<void>): void },
  renewalBudgetAtomic: string,
  fund?: BatchPoolOptions['fund'],
) {
  const f = await multisellerLoopback(null, undefined, fund);
  t.after(f.close);
  let failing = true;
  const buyer = createBuyerSessionPool({
    ...f.options,
    pool: async () => {
      const pool = await f.options.pool();
      return {
        ...pool,
        backend: async (id) => {
          const backend = await pool.backend(id);
          return {
            ...backend,
            create: async (terms) => {
              if (failing) throw new Error('synthetic create failure');
              return backend.create(terms);
            },
          };
        },
      };
    },
    policy: {
      ...f.options.policy,
      renewalBudgetAtomic,
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    },
  });
  t.after(buyer.close);
  const signal = new AbortController().signal;
  await assert.rejects(
    buyer.execute(await f.offers[0]!.quote(1), f.offers[0]!.input, signal),
  );
  failing = false;
  assert.deepEqual(f.a.calls, []);
  return { f, buyer, signal };
}

void test('an opening that failed before any deposit holds no wallet funds for the next seller', async (t) => {
  const { f, buyer, signal } = await failingFirstOpening(
    t,
    '50000',
    poolWalletFunding(async () => '15000'),
  );
  await buyer.execute(await f.offers[1]!.quote(2), f.offers[1]!.input, signal);
  assert.deepEqual(f.b.calls, ['deposit']);
});

void test('an opening that failed before any deposit holds none of the continue limit', async (t) => {
  const { f, buyer, signal } = await failingFirstOpening(t, '10000');
  await buyer.execute(await f.offers[1]!.quote(2), f.offers[1]!.input, signal);
  assert.deepEqual(f.b.calls, ['deposit']);
});

void test('the seller whose opening failed can open again within the limits it shares', async (t) => {
  const { f, buyer, signal } = await failingFirstOpening(t, '10000');
  await buyer.execute(await f.offers[0]!.quote(2), f.offers[0]!.input, signal);
  assert.deepEqual(f.a.calls, ['deposit']);
  await assert.rejects(
    buyer.execute(await f.offers[1]!.quote(3), f.offers[1]!.input, signal),
  );
  assert.deepEqual(f.b.calls, []);
});

void test('a deposit the wallet cannot fund is refused with the wallet shortfall, not as unavailable', async (t) => {
  const f = await multisellerLoopback(
    null,
    undefined,
    poolWalletFunding(async () => '5000'),
  );
  t.after(f.close);
  const buyer = createBuyerSessionPool({
    ...f.options,
    policy: {
      ...f.options.policy,
      renewalBudgetAtomic: '50000',
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    },
  });
  t.after(buyer.close);
  await assert.rejects(
    buyer.execute(
      await f.offers[0]!.quote(1),
      f.offers[0]!.input,
      new AbortController().signal,
    ),
    (error) => {
      assert.ok(error instanceof InsufficientWalletBalanceError);
      assert.equal(error.shortfall.balance_atomic, '5000');
      return true;
    },
  );
  assert.deepEqual(f.a.calls, []);
});

void test('lowering the continue limit below what is committed still serves the open channels', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const policy = {
    ...f.options.policy,
    renewalBudgetAtomic: '20000',
    whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
  };
  const first = createBuyerSessionPool({ ...f.options, policy });
  const signal = new AbortController().signal;
  await first.execute(await f.offers[0]!.quote(1), f.offers[0]!.input, signal);
  await first.execute(await f.offers[1]!.quote(2), f.offers[1]!.input, signal);
  await first.close();
  const buyer = createBuyerSessionPool({
    ...f.options,
    policy: { ...policy, renewalBudgetAtomic: '10000' },
  });
  t.after(buyer.close);
  await buyer.execute(await f.offers[0]!.quote(3), f.offers[0]!.input, signal);
  await buyer.execute(await f.offers[1]!.quote(4), f.offers[1]!.input, signal);
  assert.deepEqual(f.a.calls, ['deposit']);
  assert.deepEqual(f.b.calls, ['deposit']);
});
