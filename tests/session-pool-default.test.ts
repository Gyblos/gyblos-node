// A default profile (continue limit, no configured total) runs one channel per seller; all keys are synthetic.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { poolWalletFunding } from '@gyblos/node/buyer-wallet-check';
import {
  poolDepositLimit,
  type BuyerSessionPolicy,
} from '@gyblos/node/session-policy';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';

const CONTINUE: BuyerSessionPolicy = {
  depositAtomic: '10000',
  renewalBudgetAtomic: '20000',
  whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
  lifetimeMs: 3600000,
  withdrawDelaySeconds: 900,
};

void test('the pool limit is the configured total, else the continue limit, else only the wallet', () => {
  assert.equal(poolDepositLimit(CONTINUE), '20000');
  assert.equal(
    poolDepositLimit({ ...CONTINUE, totalDepositAtomic: '30000' }),
    '30000',
  );
  assert.equal(poolDepositLimit({}), undefined);
});

async function defaultPool(
  t: { after(run: () => Promise<void>): void },
  policy: BuyerSessionPolicy,
) {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const buyer = createBuyerSessionPool({ ...f.options, policy });
  t.after(buyer.close);
  return { f, buyer, signal: new AbortController().signal };
}

void test('a default continue profile keeps a channel with each seller at once', async (t) => {
  const { f, buyer, signal } = await defaultPool(t, CONTINUE);
  await buyer.execute(await f.offers[0]!.quote(1), f.offers[0]!.input, signal);
  await buyer.execute(await f.offers[1]!.quote(2), f.offers[1]!.input, signal);
  await buyer.execute(await f.offers[0]!.quote(3), f.offers[0]!.input, signal);
  const entries = await inspectBatchPool(f.paths);
  assert.equal(entries.length, 2);
  assert.deepEqual(f.a.calls, ['deposit']);
  assert.deepEqual(f.b.calls, ['deposit']);
});

void test('the continue limit caps charges plus every open deposit across sellers', async (t) => {
  const { f, buyer, signal } = await defaultPool(t, {
    ...CONTINUE,
    renewalBudgetAtomic: '10000',
  });
  await buyer.execute(await f.offers[0]!.quote(1), f.offers[0]!.input, signal);
  await assert.rejects(
    buyer.execute(await f.offers[1]!.quote(2), f.offers[1]!.input, signal),
    { code: SESSION_CODES.LIMIT },
  );
  assert.deepEqual(f.b.calls, []);
});

void test('pool funding refuses a deposit the wallet cannot cover after earlier deposits still in flight', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const fund = (balance: string | null) =>
    poolWalletFunding(async () => balance);
  await fund('20000')(f.a.terms, '10000');
  await assert.rejects(fund('19999')(f.a.terms, '10000'), (error) => {
    assert.ok(error instanceof InsufficientWalletBalanceError);
    return true;
  });
  await assert.rejects(fund(null)(f.a.terms, '0'), {
    code: SESSION_CODES.UNAVAILABLE,
  });
});

void test('two sellers opening at once never deposit more than the wallet holds', async (t) => {
  const deposits = () =>
    [...f.a.calls, ...f.b.calls].filter((call) => call === 'deposit').length;
  const f = await multisellerLoopback(
    null,
    undefined,
    poolWalletFunding(async () => String(15000 - 10000 * deposits())),
  );
  t.after(f.close);
  const buyer = createBuyerSessionPool({
    ...f.options,
    policy: { ...CONTINUE, renewalBudgetAtomic: '50000' },
  });
  t.after(buyer.close);
  const signal = new AbortController().signal;
  const results = await Promise.allSettled([
    buyer.execute(await f.offers[0]!.quote(1), f.offers[0]!.input, signal),
    buyer.execute(await f.offers[1]!.quote(2), f.offers[1]!.input, signal),
  ]);
  assert.equal(
    results.filter((result) => result.status === 'fulfilled').length,
    1,
  );
  assert.equal(deposits(), 1);
});
