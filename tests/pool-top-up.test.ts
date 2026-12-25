import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import {
  inspectBatchSession,
  openBatchBuyerPool,
  renewBatchSession,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_TOP_UP_STATUS,
  UnsentChannelLimitError,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { submitTopUp } from './support/channel-top-up';
import { ask, openRig } from './support/recharged-channel';

const SELLER_B = '56'.repeat(32);

async function pooled(
  t: TestContext,
  wallet: string | null | (() => Promise<string>),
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
      availableBalance: async () =>
        typeof wallet === 'function' ? wallet() : wallet,
      renew: async (expectedChannelId, terms, _switch, retire, inPool) =>
        renewBatchSession({
          paths,
          expectedChannelId,
          terms,
          retire,
          pooled: inPool,
          now: () => clock.now,
          observe: rig.observe,
        }),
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
  return { rig, clock, pool, topUp, recharge, other, committed, signal };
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

void test('a deposit made while the wallet was read makes the pool read it again', async (t) => {
  let reads = 0;
  const f = await pooled(t, async () => {
    if (++reads > 1) return '20000';
    await f.pool.allocate(f.other);
    return '70000';
  });
  assert.equal((await f.recharge())?.amountAtomic, '10000');
  assert.equal(reads, 2);
});

void test('a landed recharge that waits for the seller is not taken from the wallet twice', async (t) => {
  const f = await pooled(t, '70000');
  const request = await f.recharge();
  assert.ok(request && f.pool.spendableBalance);
  await submitTopUp(f.rig, request.transaction);
  assert.equal(
    await f.topUp.settle(false, f.signal),
    SESSION_TOP_UP_STATUS.LANDED,
  );
  assert.equal(await f.pool.spendableBalance(f.other, f.signal), '70000');
});

void test('replacing a recharged channel counts all it still holds until its close is recorded', async (t) => {
  for (const [total, fits] of [
    ['74999', false],
    ['75000', true],
  ] as const) {
    const f = await pooled(t, '70000', total);
    await f.recharge({ targetAtomic: '40000' });
    assert.equal(await f.committed(), '45000');
    const { channelId } = f.rig.buyer.snapshot();
    const next = { ...f.rig.terms, expiresAt: f.rig.terms.expiresAt + 1 };
    const id = f.rig.terms.sellerNodeId;
    assert.ok(channelId);
    if (!fits) {
      await assert.rejects(
        f.pool.admitRenewal(id, next, true),
        UnsentChannelLimitError,
      );
      continue;
    }
    await f.pool.admitRenewal(id, next, true);
    await f.rig.buyer.dispose();
    f.clock.now++;
    await f.pool.renew(id, channelId, next, true);
    assert.equal(await f.committed(), '75000');
  }
});
