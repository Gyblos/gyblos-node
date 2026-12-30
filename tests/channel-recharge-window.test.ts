import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { openFunds } from '@gyblos/buyer/paid-answer';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { endpointProtocols } from '@gyblos/transport-iroh/endpoint';

import { batchDeferred } from './support/batch-deferred';
import { endpoint } from './support/native-fixture';
import { NATIVE_TEST_OPTIONS } from './support/native-runtime';
import { rechargingPool } from './support/recharging-pool';

async function overlap(
  t: TestContext,
  loseLastAcknowledgement = false,
  native = false,
) {
  const protocols = endpointProtocols({
    batchSessions: true,
    batchBlocks: true,
    blockWindow: true,
    http: false,
  });
  const peers = native
    ? {
        buyer: await endpoint(undefined, protocols),
        seller: await endpoint(undefined, protocols),
      }
    : undefined;
  if (peers) t.after(() => peers.buyer.close());
  const release = batchDeferred<void>();
  const started = batchDeferred<void>();
  let calls = 0;
  const f = await rechargingPool(t, {
    peers,
    blocks: true,
    blockWindow: 3,
    tokenAtomic: 80,
    generating: async () => {
      if (++calls === 1) {
        started.resolve();
        await release.promise;
      }
    },
  });
  const first = f.ask(98, 178, t.signal);
  try {
    await Promise.race([started.promise, first]);
    const second = await f.ask(98, 178, t.signal);
    assert.equal(second.approval.approvedAtomic, '8000');
    assert.equal(calls, 2);
    assert.equal(f.sent.length, 0);
    if (loseLastAcknowledgement) f.loseAcceptance(true, 1);
  } finally {
    release.resolve();
    if (loseLastAcknowledgement) await assert.rejects(first);
    else await first;
  }
  return f;
}

for (const native of [false, true])
  void test(
    'F06 window keeps a live stream while a sibling finishes and replenishes the channel after both settle over ' +
      (native ? 'Iroh' : 'TCP'),
    { timeout: 60_000, ...(native && NATIVE_TEST_OPTIONS) },
    async (t) => {
      const f = await overlap(t, false, native);
      const row = await f.until(
        (entry) => !!entry.recharged && !entry.recharged.pendingAtomic,
      );
      assert.equal(row.snapshot.cumulativeAtomic, '16000');
      assert.equal(row.snapshot.reservedAtomic, '0');
      assert.equal(row.recharged?.depositAtomic, '46000');
      const usable = openFunds(
        f.rig.terms.depositAtomic,
        () => inspectBatchPool(f.paths),
        () => f.clock.now,
      );
      assert.equal(await usable(f.rig.terms.sellerNodeId), '30000');
      assert.equal(f.sent.length, 1);
      const next = await f.ask(8, 176, t.signal);
      assert.equal(next.approval.approvedAtomic, '800');
      assert.equal(next.approval.depositAtomic, '46000');
      assert.equal(await usable(f.rig.terms.sellerNodeId), '29200');
      assert.equal(
        (await f.stored())?.snapshot.channelId,
        row.snapshot.channelId,
      );
      assert.equal(f.sent.length, 1);
    },
  );

void test(
  'F06 an ambiguous sibling signature stops an automatic recharge',
  { timeout: 60_000 },
  async (t) => {
    const f = await overlap(t, true);
    await f.host().close();
    const row = await f.stored();
    assert.ok(row?.pending);
    assert.equal(row.recharged, undefined);
    assert.equal(f.sent.length, 0);
  },
);
