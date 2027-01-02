import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  inspectBatchPool,
  openBatchBuyerPool,
  type BatchPoolOptions,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
  UnsentChannelLimitError,
} from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';

const WITHDRAWAL_MARKERS = {
  REQUESTED: 'gyblos:withdrawal',
  INTENDED: 'gyblos:withdrawal:intent',
} as const;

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
  const earlier = row.stored!.snapshot.channelId;
  assert.deepEqual(after.stored?.settledChannelIds, [earlier]);
  assert.equal((await pool.list()).length, 2);
  await renew();
});

for (const marker of Object.values(WITHDRAWAL_MARKERS))
  void test(`a channel the buyer asked to withdraw renews once it is settled, never before (${marker})`, async (t) => {
    const { f, row, pool, renew } = await settled(t, '40000');
    const { state } = batchPoolChannelPaths(f.paths, row.terms.sellerNodeId);
    const saved = JSON.parse(await readFile(state, 'utf8'));
    saved.pending[marker] = '{}';
    await writeFile(
      state,
      JSON.stringify({
        ...saved,
        state: SESSION_STATES.OPEN,
        settlement: null,
      }),
    );
    await assert.rejects(renew(), { code: SESSION_CODES.UNVERIFIED });
    await writeFile(state, JSON.stringify(saved));
    await renew();
    const after = (await pool.list()).find(
      (entry) => entry.terms.sellerNodeId === row.terms.sellerNodeId,
    );
    assert.equal(after?.stored?.snapshot.channelId, '');
    assert.equal(after.priorSpentAtomic, row.stored!.snapshot.cumulativeAtomic);
  });

void test('the live limit and the wallet refuse a renewal before the catalog or channel changes', async (t) => {
  let empty = false;
  for (const wallet of [false, true]) {
    empty = false;
    const { f, pool, rows, row, next } = await settled(
      t,
      '40000',
      async (terms) => {
        if (empty) throw new UnsentChannelLimitError(terms.sellerNodeId);
      },
    );
    empty = wallet;
    await pool.dispose();
    const lowered = await f.options.pool(wallet ? '40000' : '19999');
    t.after(() => lowered.dispose());
    await assert.rejects(
      lowered.renew(
        row.terms.sellerNodeId,
        row.stored!.snapshot.channelId!,
        next,
        false,
      ),
      UnsentChannelLimitError,
    );
    assert.deepEqual(
      (await lowered.list()).map((entry) => [
        entry.terms,
        entry.stored?.snapshot,
      ]),
      rows.map((entry) => [entry.terms, entry.stored?.snapshot]),
    );
    assert.deepEqual(f.a.calls, ['deposit', 'refund']);
  }
});

void test('a renewal fits when the other sellers live deposits plus the new deposit stay within the limit', async (t) => {
  const { pool, row, next, renew } = await settled(t, '20000');
  assert.deepEqual(await pool.budget(), {
    committedAtomic: '10000',
    availableAtomic: '10000',
  });
  await renew();
  const after = (await pool.list()).find(
    (entry) => entry.terms.sellerNodeId === row.terms.sellerNodeId,
  )!;
  assert.deepEqual(after.terms, next);
  assert.deepEqual(await pool.budget(), {
    committedAtomic: '20000',
    availableAtomic: '0',
  });
});

void test('a retiring renewal counts the old deposit, and the retired deposit stays counted until its settlement is recorded', async (t) => {
  const { f, pool, rows, row, next } = await settled(t, '20000');
  const b = rows.find(
    (entry) => entry.terms.sellerNodeId === f.b.terms.sellerNodeId,
  )!;
  const retireB = (target: typeof pool) =>
    target.renew(
      b.terms.sellerNodeId,
      b.stored!.snapshot.channelId!,
      { ...b.terms, expiresAt: b.terms.expiresAt + 1 },
      true,
    );
  await pool.dispose();
  const tight = await f.options.pool('19999');
  await assert.rejects(retireB(tight), UnsentChannelLimitError);
  await tight.dispose();
  const exact = await f.options.pool('20000');
  await retireB(exact);
  await exact.dispose();
  const reopened = await f.options.pool('19999');
  t.after(() => reopened.dispose());
  assert.deepEqual(await reopened.budget(), {
    committedAtomic: '10000',
    availableAtomic: '9999',
  });
  await assert.rejects(
    reopened.renew(
      row.terms.sellerNodeId,
      row.stored!.snapshot.channelId!,
      next,
      false,
    ),
    UnsentChannelLimitError,
  );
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

void test('a settled pool channel takes the new signed width and keeps the previous proof and spend', async (t) => {
  const { pool, row, next } = await settled(t, '40000');
  const entry = await pool.allocate(next, 4);
  assert.equal(entry.stored?.blockWindow, 4);
  assert.deepEqual(entry.stored?.settledChannelIds, [
    row.stored!.snapshot.channelId,
  ]);
  assert.equal(
    entry.stored?.priorSpentAtomic,
    row.stored!.snapshot.cumulativeAtomic,
  );
  assert.equal(entry.stored?.snapshot.channelId, '');
});

void test('a retried pool renewal cannot overwrite a newer profile with the same terms', async (t) => {
  const { pool, row, next } = await settled(t, '40000');
  const channel = row.stored!.snapshot.channelId;
  const id = next.sellerNodeId;
  await pool.renew(id, channel, next, false, 4);
  await pool.renew(id, channel, next, false, 4);
  await assert.rejects(pool.renew(id, channel, next, false, 2), {
    code: SESSION_CODES.BINDING,
  });
  assert.equal(
    (await pool.list()).find((entry) => entry.terms.sellerNodeId === id)?.stored
      ?.blockWindow,
    4,
  );
});
