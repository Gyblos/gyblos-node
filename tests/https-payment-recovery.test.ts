import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchDeferred } from './support/batch-deferred';
import { httpsRecovery } from './support/https-recovery';

const bounded = { timeout: 30_000 };

void test(
  'a cut HTTP/2 answer keeps one seller in doubt until a restart verifies its unpaid turn',
  bounded,
  async (t) => {
    const f = await httpsRecovery(t);
    const { rig, firstId, observed } = f;
    await f.ask(0, 1);
    const before = rig.a.seller().snapshot();
    assert.equal(before.cumulativeAtomic, '40');
    const cancelled = batchDeferred<boolean>();
    rig.offers[0]!.generate(async ({ signal, onText }) => {
      assert.ok(onText && signal);
      try {
        await onText('a');
        const stop = AbortSignal.any([signal, t.signal]);
        if (!stop.aborted) await once(stop, 'abort');
        stop.throwIfAborted();
        return assert.fail('Interrupted generation continued');
      } finally {
        cancelled.resolve(signal.aborted);
      }
    });
    let visible = '';
    await assert.rejects(
      f.ask(0, 2, async (text) => {
        visible += text;
        f.cut();
      }),
    );
    assert.equal(visible, 'a');
    assert.equal(await cancelled.promise, true);
    const pending = await f.primaryRow();
    assert.equal(pending?.stored?.snapshot.channelId, before.channelId);
    assert.equal(pending?.stored?.snapshot.cumulativeAtomic, '40');
    assert.equal(pending?.stored?.pending, true);
    assert.equal(pending?.terms.depositAtomic, '10000');
    assert.equal(await f.buyer().unresolved(firstId), true);
    await assert.rejects(f.ask(0, 3), { code: SESSION_CODES.STATUS_UNKNOWN });
    await f.checkOther();
    assert.deepEqual(observed.counts(), {
      executions: 2,
      attempts: 1,
      approvals: 1,
    });
    assert.deepEqual(rig.a.calls, ['deposit']);
    const snapshots = observed.snapshots();
    await f.restart();
    const restored = await f.primaryRow();
    assert.equal(restored?.stored?.pending, true);
    assert.equal(restored?.requestId, pending?.requestId);
    assert.equal(await f.buyer().unresolved(firstId), false);
    assert.ok(observed.snapshots() > snapshots);
    assert.deepEqual(await f.buyer().doubtful(), []);
    const after = await f.primaryRow();
    assert.equal(after?.stored?.snapshot.channelId, before.channelId);
    assert.equal(after?.stored?.snapshot.cumulativeAtomic, '40');
    assert.equal(after?.stored?.snapshot.reservedAtomic, '0');
    assert.equal(after?.stored?.pending, false);
    assert.equal(after?.requestId, null);
    assert.equal(rig.offers[0]!.generations(), 2);
    assert.deepEqual(observed.counts(), {
      executions: 2,
      attempts: 1,
      approvals: 1,
    });
    assert.deepEqual(await f.settleFirst(), {
      chargedAtomic: '40',
      refundedAtomic: '9960',
    });
    assert.deepEqual(rig.a.calls, ['deposit', 'refund']);
  },
);

void test(
  'a lost HTTP/2 approval acknowledgement recovers only the original voucher after both journals reopen',
  bounded,
  async (t) => {
    const f = await httpsRecovery(t);
    const { rig, firstId, observed } = f;
    observed.loseAck();
    const answer = await f.ask(0, 1);
    assert.equal(answer.approval.approvedAtomic, '40');
    const { channelId, cumulativeAtomic } = rig.a.seller().snapshot();
    assert.equal(cumulativeAtomic, '40');
    const before = await f.primaryRow();
    assert.equal(before?.stored?.pending, true);
    assert.equal(before?.stored?.recoverable, true);
    assert.equal(before?.stored?.snapshot.cumulativeAtomic, '40');
    assert.deepEqual(observed.counts(), {
      executions: 1,
      attempts: 1,
      approvals: 1,
    });
    assert.equal(await f.buyer().unresolved(firstId), true);
    await f.checkOther();
    await f.restart();
    assert.equal((await f.primaryRow())?.stored?.recoverable, true);
    assert.equal(await f.buyer().unresolved(firstId), false);
    assert.equal(await f.buyer().unresolved(firstId), false);
    assert.equal((await f.primaryRow())?.stored?.pending, false);
    assert.equal(rig.a.seller().snapshot().channelId, channelId);
    assert.equal(rig.a.seller().snapshot().cumulativeAtomic, '40');
    assert.equal(rig.offers[0]!.generations(), 1);
    assert.deepEqual(observed.counts(), {
      executions: 1,
      attempts: 2,
      approvals: 1,
    });
    assert.deepEqual(rig.a.calls, ['deposit']);
    assert.deepEqual(await f.settleFirst(), {
      chargedAtomic: '40',
      refundedAtomic: '9960',
    });
    assert.deepEqual(rig.a.calls, ['deposit', 'refund']);
  },
);
