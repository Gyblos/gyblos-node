import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  blockTestMeter,
  configureBlockEngine,
} from './support/batch-block-product';
import { batchDeferred } from './support/batch-deferred';
import { multisellerLoopback } from './support/multiseller-session';

void test(
  'R02 lost B acknowledgement keeps the whole seller deposit committed while A is live',
  { timeout: 30000 },
  async (t) => {
    const f = await multisellerLoopback(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      true,
      2,
    );
    const offers = f.offers[0]!;
    const other = f.offers[1]!;
    configureBlockEngine(offers);
    configureBlockEngine(other);
    const pool = createBuyerSessionPool({
      ...f.options,
      meter: blockTestMeter,
    });
    const start = batchDeferred<void>();
    const release = batchDeferred<void>();
    const stop = new AbortController();
    t.after(async () => {
      stop.abort();
      release.resolve();
      await pool.close();
      await f.close();
    });
    const id = f.a.terms.sellerNodeId;
    const run = async (n: number) =>
      pool.execute(await offers.quote(n), offers.input, t.signal);
    await run(1);
    const a = pool.execute(
      await offers.quote(2),
      offers.input,
      stop.signal,
      async () => {
        start.resolve();
        await release.promise;
      },
    );
    const stopped = assert.rejects(a, () => stop.signal.aborted);
    let signature: string | undefined;
    const seller = f.a.seller();
    try {
      await Promise.race([start.promise, a]);
      const b = await offers.quote(3);
      const original = seller.acceptBlock.bind(seller);
      let lost = 0;
      const disconnect = new AbortController();
      t.mock.method(
        seller,
        'acceptBlock',
        async (...args: Parameters<typeof original>) => {
          await original(...args);
          if (args[0].bill.requestId === b.offer.requestId) {
            lost++;
            signature = args[1].signature;
            disconnect.abort();
          }
        },
      );
      await assert.rejects(pool.execute(b, offers.input, disconnect.signal));
      assert.equal(stop.signal.aborted, false);
      assert.equal(lost, 1);
      assert.equal(await pool.unresolved(id), true);
      await assert.rejects(run(4), { code: SESSION_CODES.UNVERIFIED });
      assert.equal(offers.generations(), 3);
      const row = (await f.options.inspect()).find(
        (entry) => entry.terms.sellerNodeId === id,
      )!;
      assert.equal(row.uncertain, true);
      assert.equal(row.refundedAtomic, '0');
      assert.equal(row.terms.depositAtomic, '10000');
      assert.equal(await pool.unresolved(f.b.terms.sellerNodeId), false);
      const result = await pool.execute(
        await other.quote(5),
        other.input,
        t.signal,
      );
      assert.equal(result.approval.approvedAtomic, '80');
      assert.equal(other.generations(), 1);
    } finally {
      stop.abort();
      release.resolve();
      await stopped;
    }
    const total = seller.snapshot().cumulativeAtomic;
    const resume = seller.resumeBlock.bind(seller);
    const unavailable = t.mock.method(seller, 'resumeBlock', async () => {
      throw new Error('Unavailable proof');
    });
    assert.equal(await pool.unresolved(id), true);
    unavailable.mock.restore();
    const held = (await f.options.inspect()).find(
      (entry) => entry.terms.sellerNodeId === id,
    )!;
    assert.equal(held.uncertain, true);
    assert.equal(held.refundedAtomic, '0');
    const proof = t.mock.method(
      seller,
      'resumeBlock',
      async (...args: Parameters<typeof resume>) => {
        assert.ok(signature && args[0].voucher.signature === signature);
        return resume(...args);
      },
    );
    assert.equal(await pool.unresolved(id), false);
    assert.equal(proof.mock.callCount(), 1);
    const resolved = (await f.options.inspect()).find(
      (entry) => entry.terms.sellerNodeId === id,
    )!;
    assert.equal(resolved.uncertain, false);
    assert.equal(resolved.stored?.snapshot.reservedAtomic, '0');
    assert.equal(resolved.stored?.snapshot.cumulativeAtomic, total);
    assert.equal(seller.snapshot().cumulativeAtomic, total);
    assert.equal(offers.generations(), 3);
    assert.equal((await run(6)).approval.approvedAtomic, '80');
    assert.deepEqual(f.a.calls, ['deposit']);
    assert.deepEqual(f.b.calls, ['deposit']);
  },
);
