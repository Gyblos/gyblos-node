import assert from 'node:assert/strict';
import filesystem from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { test, type TestContext } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';
import { writeJournal } from './support/pool-slots';

const benchmark = process.env.GYBLOS_POOL_SUMMARY_BENCHMARK === '1';

async function paidPool(t: TestContext, count: number, close = false) {
  if (count > BATCH_SESSION_DEFAULTS.maxSessions)
    t.mock.property<{ readonly maxSessions: number }, 'maxSessions'>(
      BATCH_SESSION_DEFAULTS,
      'maxSessions',
      count,
    );
  const f = await multisellerLoopback(
    String(count * 10_000),
    undefined,
    undefined,
    {
      buyerNodeId: '12'.repeat(32),
      sellers: Array.from({ length: count }, (_, index) =>
        (index + 1).toString(16).padStart(64, 'a'),
      ),
    },
  );
  t.after(f.close);
  const pool = await f.options.pool();
  const buyer = createBuyerSessionPool({
    ...f.options,
    pool: async () => pool,
  });
  t.after(buyer.close);
  for (const [index, offer] of f.offers.entries()) {
    await buyer.execute(await offer.quote(index + 1), offer.input, t.signal);
    if (close)
      await buyer.closeChannel(f.rigs[index]!.terms.sellerNodeId, t.signal);
  }
  return { f, pool, buyer };
}

for (const count of benchmark ? [2, 8, 32] : [2])
  for (const operation of ['reconcile', 'settle'] as const)
    void test(`pool-wide ${operation} scans the journals of ${count} sellers only once`, async (t) => {
      const { f, pool, buyer } = await paidPool(t, count, benchmark);
      if (!benchmark && operation === 'reconcile')
        for (const rig of f.rigs) await rig.seller().close();
      const rows = await pool.list();
      assert.equal(rows.length, count);
      const list = t.mock.method(pool, 'list');
      const states = new Set(
        rows.map(
          ({ terms }) =>
            batchPoolChannelPaths(f.paths, terms.sellerNodeId).state,
        ),
      );
      const open = filesystem.open;
      let reads = 0;
      t.mock.method(filesystem, 'open', (...args: Parameters<typeof open>) => {
        if (typeof args[0] === 'string' && states.has(args[0])) reads++;
        return open(...args);
      });
      syncBuiltinESMExports();
      t.after(() => {
        t.mock.restoreAll();
        syncBuiltinESMExports();
      });
      const charged = rows.reduce(
        (sum, row) => sum + BigInt(row.stored!.snapshot.cumulativeAtomic),
        0n,
      );
      const deposited = rows.reduce(
        (sum, row) => sum + BigInt(row.terms.depositAtomic),
        0n,
      );
      const start = performance.now();
      assert.deepEqual(await buyer[operation](t.signal), {
        chargedAtomic: String(charged),
        refundedAtomic: String(deposited - charged),
      });
      if (benchmark)
        t.diagnostic(
          `${operation} ${count} sellers: ${reads} journal opens in ${(performance.now() - start).toFixed(2)} ms`,
        );
      assert.equal(list.mock.callCount(), 1);
      assert.equal(reads, count * (operation === 'reconcile' ? 5 : 6));
    });

void test('a summary rereads and validates each seller journal after listing', async (t) => {
  const { f, pool, buyer } = await paidPool(t, 2);
  for (const rig of f.rigs) await rig.seller().close();
  const bad = f.a.terms.sellerNodeId;
  const good = f.b.terms.sellerNodeId;
  const wrongJournal = await filesystem.readFile(
    batchPoolChannelPaths(f.paths, good).state,
    'utf8',
  );
  const list = pool.list;
  const before = await list();
  assert.deepEqual(await pool.get(bad), before[0]);
  assert.equal(await pool.get('00'.repeat(32)), undefined);
  t.mock.method(pool, 'list', async () => {
    const rows = await list();
    await writeJournal(f.paths, bad, wrongJournal);
    return rows;
  });
  assert.equal(await buyer.reconcile(t.signal), undefined);
  await assert.rejects(pool.get(bad), { code: SESSION_CODES.UNVERIFIED });
  const settled = await pool.get(good);
  assert.ok(settled);
  assert.equal(settled.stored?.snapshot.state, SESSION_STATES.CLOSED);
  assert.notEqual(settled.refundedAtomic, '0');
  await assert.rejects(inspectBatchPool(f.paths), {
    code: SESSION_CODES.UNVERIFIED,
  });
});
