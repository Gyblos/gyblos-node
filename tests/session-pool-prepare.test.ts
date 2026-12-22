import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import type { BuyerSessionPolicy } from '@gyblos/node/session-policy';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';

const CONTINUE: BuyerSessionPolicy = {
  depositAtomic: '10000',
  renewalBudgetAtomic: '20000',
  whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
  lifetimeMs: 3600000,
  withdrawDelaySeconds: 900,
};

async function preparingPool(
  t: { after(run: () => Promise<void>): void },
  wallet?: string,
  sellerDeposit = '10000',
  depositAtomic = sellerDeposit,
) {
  const f = await multisellerLoopback(
    null,
    sellerDeposit,
    undefined,
    undefined,
    wallet,
  );
  t.after(f.close);
  const buyer = createBuyerSessionPool({
    ...f.options,
    policy: { ...CONTINUE, depositAtomic },
  });
  t.after(buyer.close);
  return { f, buyer, signal: new AbortController().signal };
}

void test('preparing opens one channel with no request, and the first question reuses it', async (t) => {
  const { f, buyer, signal } = await preparingPool(t);
  assert.equal(await buyer.prepare(await f.offers[0]!.quote(1), signal), true);
  assert.equal(f.prepared(), 1);
  const [prepared] = await inspectBatchPool(f.paths);
  assert.equal(prepared?.requestId, null);
  assert.equal(prepared?.stored?.snapshot.state, 'open');
  assert.equal(prepared?.stored?.snapshot.reservedAtomic, '0');

  await buyer.execute(await f.offers[0]!.quote(2), f.offers[0]!.input, signal);
  assert.equal(f.prepared(), 1);
  assert.deepEqual(f.a.calls, ['deposit']);
  assert.equal((await inspectBatchPool(f.paths)).length, 1);
});

void test('preparing a seller that already has an open channel opens nothing', async (t) => {
  const { f, buyer, signal } = await preparingPool(t);
  assert.equal(await buyer.prepare(await f.offers[0]!.quote(1), signal), true);
  assert.equal(await buyer.prepare(await f.offers[0]!.quote(2), signal), false);
  assert.equal(f.prepared(), 1);
  assert.deepEqual(f.a.calls, ['deposit']);
  assert.equal((await inspectBatchPool(f.paths)).length, 1);
});

void test('a wallet below the minimum deposit refuses the preparation and records nothing', async (t) => {
  const { f, buyer, signal } = await preparingPool(t, '5000');
  await assert.rejects(
    buyer.prepare(await f.offers[0]!.quote(1), signal),
    InsufficientWalletBalanceError,
  );
  assert.equal(f.prepared(), 0);
  assert.deepEqual(await inspectBatchPool(f.paths), []);
});

void test('a wallet below the default deposit opens with its balance when that covers the minimum', async (t) => {
  const { f, buyer, signal } = await preparingPool(
    t,
    '15000',
    '15000',
    '20000',
  );
  assert.equal(await buyer.prepare(await f.offers[0]!.quote(1), signal), true);
  const [prepared] = await inspectBatchPool(f.paths);
  assert.equal(prepared?.terms.depositAtomic, '15000');
});

void test('a refused preparation leaves no pool state and the next question opens as usual', async (t) => {
  const { f, buyer, signal } = await preparingPool(t);
  const quote = await f.offers[0]!.quote(1);
  await assert.rejects(buyer.prepare({ ...quote, signature: 'ab' }, signal));
  assert.deepEqual(await inspectBatchPool(f.paths), []);

  await buyer.execute(await f.offers[0]!.quote(2), f.offers[0]!.input, signal);
  assert.equal(f.prepared(), 1);
  assert.deepEqual(f.a.calls, ['deposit']);
});

for (const path of ['execute', 'prepare'] as const)
  void test(`${path} records only a refusal that left the deposit unsent`, async (t) => {
    for (const code of [
      SESSION_CODES.FEE_PAYER_RENT,
      SESSION_CODES.UNAVAILABLE,
    ]) {
      const f = await multisellerLoopback(null, '10000', undefined, {
        buyerNodeId: '12'.repeat(32),
        sellers: ['34'.repeat(32), '56'.repeat(32)],
        openingFunds: async () => sessionFail(code),
      });
      t.after(f.close);
      const refused: string[] = [];
      const buyer = createBuyerSessionPool({
        ...f.options,
        policy: CONTINUE,
        pool: async () => ({
          ...(await f.options.pool()),
          noteRefusedOpening: async (id) => {
            refused.push(id);
          },
        }),
      });
      t.after(buyer.close);
      const quote = await f.offers[0]!.quote(1);
      const { signal } = new AbortController();
      await assert.rejects(
        path === 'execute'
          ? buyer.execute(quote, f.offers[0]!.input, signal)
          : buyer.prepare(quote, signal),
        { code },
      );
      const unsent = code === SESSION_CODES.FEE_PAYER_RENT;
      assert.deepEqual(refused, unsent ? [f.a.terms.sellerNodeId] : []);
    }
  });
