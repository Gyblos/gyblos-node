import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  inspectBatchPool,
  openBatchBuyerPool,
  type BatchPoolOptions,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  UnsentChannelLimitError,
} from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';

async function settled(
  t: { after(run: () => Promise<void>): void },
  total: string,
  fund?: BatchPoolOptions['fund'],
) {
  const f = await multisellerLoopback(total, undefined, fund);
  t.after(f.close);
  const host = createBuyerSessionPool(f.options);
  for (const offer of f.offers)
    await host.execute(
      await offer.quote(1),
      offer.input,
      AbortSignal.timeout(10_000),
    );
  await f.a.seller().close();
  await host.reconcile(AbortSignal.timeout(10_000));
  await host.close();
  const rows = await inspectBatchPool(f.paths);
  const row = rows.find(
    (entry) => entry.terms.sellerNodeId === f.a.terms.sellerNodeId,
  )!;
  assert.equal(row.stored?.snapshot.state, 'closed');
  const pool = await f.options.pool();
  t.after(() => pool.dispose());
  f.a.time(f.a.now() + 1);
  const next = { ...row.terms, expiresAt: row.terms.expiresAt + 1 };
  const renew = () =>
    pool.renew(
      row.terms.sellerNodeId,
      row.stored!.snapshot.channelId!,
      next,
      false,
    );
  return { f, pool, rows, row, next, renew };
}

void test('a settled pool channel renews in its own slot and keeps its charge as prior spending', async (t) => {
  const { f, pool, row, next, renew } = await settled(t, '40000');
  await renew();
  const after = (await pool.list()).find(
    (entry) => entry.terms.sellerNodeId === f.a.terms.sellerNodeId,
  )!;
  assert.deepEqual(after.terms, next);
  assert.equal(after.refundedAtomic, '0');
  assert.equal(after.priorSpentAtomic, row.stored!.snapshot.cumulativeAtomic);
  assert.equal(after.stored?.snapshot.channelId, '');
  assert.equal((await pool.list()).length, 2);
  await renew();
});

void test('the shared limit and the wallet refuse a renewal before the catalog or channel changes', async (t) => {
  let walletEmpty = false;
  for (const total of ['20000', '40000']) {
    const { f, pool, rows, renew } = await settled(t, total, async (terms) => {
      if (walletEmpty) throw new UnsentChannelLimitError(terms.sellerNodeId);
    });
    walletEmpty = total === '40000';
    await assert.rejects(renew(), UnsentChannelLimitError);
    assert.deepEqual(
      (await pool.list()).map((entry) => [entry.terms, entry.stored?.snapshot]),
      rows.map((entry) => [entry.terms, entry.stored?.snapshot]),
    );
    assert.deepEqual(f.a.calls, ['deposit', 'refund']);
  }
});

void test('a renewal that fails before the channel rotates restores the original row', async (t) => {
  const { f, pool, rows, row, next } = await settled(t, '40000');
  await pool.dispose();
  const failing = await openBatchBuyerPool({
    paths: f.paths,
    totalDepositAtomic: '40000',
    now: f.a.now,
    backend: async () => ({
      inspect: async () => undefined,
      create: async () => assert.fail('no channel construction'),
      observe: async () => assert.fail('no observation'),
      renew: async () => {
        throw new Error('synthetic crash before rotation');
      },
    }),
  });
  t.after(() => failing.dispose());
  await assert.rejects(
    failing.renew(
      row.terms.sellerNodeId,
      row.stored!.snapshot.channelId!,
      next,
      false,
    ),
    { code: SESSION_CODES.UNAVAILABLE },
  );
  const after = await failing.list();
  assert.deepEqual(
    after.map((entry) => [entry.terms, entry.priorSpentAtomic]),
    rows.map((entry) => [entry.terms, entry.priorSpentAtomic]),
  );
});
