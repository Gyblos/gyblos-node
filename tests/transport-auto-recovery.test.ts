import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BUYER_TRANSPORT } from '@gyblos/config/network';

import { NATIVE_TEST_OPTIONS } from './support/native-runtime';
import { autoRecovery } from './support/transport-auto-recovery';

const { AUTO, HTTPS, IROH } = BUYER_TRANSPORT;

for (const [from, to] of [
  [IROH, HTTPS],
  [HTTPS, IROH],
] as const)
  void test(
    'T02 auto recovers a signed session/7 checkpoint from ' +
      from +
      ' over ' +
      to +
      ' only after a signed presence authorizes that route',
    { ...NATIVE_TEST_OPTIONS, timeout: 60000 },
    async (t) => {
      const f = await autoRecovery(t, from);
      const first = await f.ask(1);
      assert.equal(first.approval.approvedAtomic, '80');
      const opened = await f.row();
      const channel = opened.stored!.snapshot.channelId;
      assert.ok(channel);
      assert.deepEqual([...new Set(f.connected)], [from]);
      assert.ok(f.reads() > 0);
      f.observed.loseAck();
      await assert.rejects(f.ask(2));
      const interrupted = await f.row();
      assert.equal(interrupted.stored?.pending, true);
      assert.equal(f.generations(), 2);
      assert.deepEqual([...new Set(f.connected)], [from]);
      const before = f.observed.counts();
      assert.deepEqual(before, { executions: 2, attempts: 4, approvals: 4 });
      const attempts = f.attempts.length;
      const reads = f.reads();
      await f.restart(from);
      assert.equal(await f.recover(), true);
      assert.ok(f.reads() > reads);
      assert.deepEqual([...new Set(f.attempts.slice(attempts))], [from]);
      assert.deepEqual(f.observed.counts(), before);
      assert.equal((await f.row()).stored?.pending, true);
      assert.deepEqual(f.calls, ['deposit']);
      const split = f.connected.length;
      const blocked = f.reads();
      await f.restart(AUTO);
      assert.equal(await f.recover(), false);
      assert.ok(f.reads() > blocked);
      assert.equal(await f.recover(), false);
      const recovered = await f.row();
      assert.deepEqual(recovered.terms, opened.terms);
      assert.equal(recovered.stored?.snapshot.channelId, channel);
      assert.equal(recovered.stored?.pending, false);
      assert.equal(recovered.stored?.snapshot.reservedAtomic, '0');
      assert.equal(recovered.stored?.snapshot.cumulativeAtomic, '112');
      assert.equal(f.generations(), 2);
      assert.deepEqual(f.observed.counts(), {
        executions: 2,
        attempts: 5,
        approvals: 4,
      });
      assert.equal(f.buyer.length, 1);
      assert.equal(f.seller.length, 1);
      const paid = f.buyer[0]!;
      const issued = f.seller[0]!;
      assert.equal(issued.record.requestId, '1'.padStart(32, '0'));
      for (const record of [paid.context, issued.record]) {
        assert.equal(record.owner, opened.terms.owner);
        assert.equal(record.sellerNodeId, opened.terms.sellerNodeId);
        assert.equal(record.buyerNodeId, opened.terms.buyerNodeId);
      }
      assert.equal(paid.context.requestId, issued.record.requestId);
      assert.equal(paid.context.requestDigest, issued.record.requestDigest);
      assert.deepEqual(paid.payment, issued.payment);
      assert.equal(issued.payment.amountAtomic, '80');
      assert.equal(issued.payment.channel?.channelId, channel);
      assert.deepEqual((await f.settle()).settlement, {
        chargedAtomic: '112',
        refundedAtomic: '9888',
      });
      assert.deepEqual([...new Set(f.connected.slice(split))], [to]);
      assert.deepEqual(f.calls, ['deposit', 'refund']);
    },
  );
