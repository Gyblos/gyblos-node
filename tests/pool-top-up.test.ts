import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import {
  inspectBatchSession,
  openBatchBuyerPool,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { ask, openRig } from './support/recharged-channel';

const SELLER_B = '56'.repeat(32);

async function pooled(
  t: TestContext,
  wallet: string | null,
  totalDepositAtomic?: string,
) {
  const { rig, clock } = await openRig(t, '30000');
  await ask(rig, '25000', '25000');
  const pool = await openBatchBuyerPool({
    paths: batchPoolPathsIn({ GYBLOS_HOME: rig.root }),
    now: () => clock.now,
    totalDepositAtomic,
    backend: async (paths) => ({
      inspect: () => inspectBatchSession(paths),
      create: async () => rig.buyer,
      observe: async () => undefined,
      availableBalance: async () => wallet,
    }),
  });
  t.after(() => pool.dispose());
  const { topUp } = rig.buyer;
  assert.ok(topUp);
  const { channelId } = rig.buyer.snapshot();
  const signal = AbortSignal.timeout(10_000);
  const recharge = async (
    request: {
      targetAtomic?: string;
      minimumAtomic?: bigint;
      reservedAtomic?: bigint;
      channelId?: string;
    } = {},
  ) => {
    const sign = await topUp.prepare(signal);
    assert.ok(pool.topUp);
    return pool.topUp(
      rig.terms,
      {
        channelId,
        targetAtomic: '25000',
        minimumAtomic: 10_000n,
        reservedAtomic: 0n,
        ...request,
      },
      sign,
      signal,
    );
  };
  const other: PaymentSessionTerms = {
    ...rig.terms,
    sellerNodeId: SELLER_B,
    depositAtomic: '10000',
  };
  const committed = async () => (await pool.budget()).committedAtomic;
  return { rig, pool, topUp, recharge, other, committed, signal };
}

void test('the pool signs the wanted amount and counts only what stays committed', async (t) => {
  const f = await pooled(t, '70000');
  assert.equal(await f.committed(), '30000');
  assert.equal((await f.recharge())?.amountAtomic, '25000');
  assert.equal(await f.committed(), '30000');
  const [row] = await f.pool.list();
  assert.deepEqual(row?.stored?.recharged, {
    depositAtomic: '30000',
    committedAtomic: '30000',
    pendingAtomic: '25000',
  });
});

void test('a recharge above the first deposit raises what the pool counts as committed', async (t) => {
  const f = await pooled(t, '70000');
  assert.equal(
    (await f.recharge({ targetAtomic: '40000' }))?.amountAtomic,
    '40000',
  );
  assert.equal(await f.committed(), '45000');
});

void test('a recharge never takes more than the wallet or the total budget leaves', async (t) => {
  const wallet = await pooled(t, '24000');
  const short = await wallet.recharge({ reservedAtomic: 4_000n });
  assert.equal(short?.amountAtomic, '20000');
  const capped = await pooled(t, '70000', '45000');
  await capped.pool.allocate(capped.other);
  assert.equal(
    (await capped.recharge({ targetAtomic: '40000' }))?.amountAtomic,
    '30000',
  );
  assert.equal(await capped.committed(), '45000');
});

void test('nothing is signed when the wallet covers less than the minimum or is unknown', async (t) => {
  for (const wallet of ['9999', null]) {
    const f = await pooled(t, wallet);
    assert.equal(await f.recharge(), undefined);
    assert.equal(f.topUp.pending(), undefined);
  }
  const wanted = await pooled(t, '20000');
  assert.equal(await wanted.recharge({ minimumAtomic: 20_001n }), undefined);
  assert.equal(wanted.topUp.pending(), undefined);
});

void test('a recharge in flight is not offered as wallet balance to another channel', async (t) => {
  const f = await pooled(t, '70000');
  assert.ok(f.pool.spendableBalance);
  assert.equal(await f.pool.spendableBalance(f.other, f.signal), '70000');
  await f.recharge();
  assert.equal(await f.pool.spendableBalance(f.other, f.signal), '45000');
  assert.equal(await f.pool.spendableBalance(f.rig.terms, f.signal), '45000');
});

void test('the pool refuses a recharge for a channel it no longer holds', async (t) => {
  const f = await pooled(t, '70000');
  await assert.rejects(f.recharge({ channelId: 'another-channel' }), {
    code: SESSION_CODES.BINDING,
  });
  assert.equal(f.topUp.pending(), undefined);
});
