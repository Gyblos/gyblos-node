import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { createBatchBuyer } from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  type SessionRequest,
} from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';
import { blockIntent } from './support/session-block-intent';

async function setup(t: TestContext) {
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const rig = await sessionRig({ maxInFlight: 3 });
  cleanup.defer(() => rm(rig.root, { recursive: true, force: true }));
  cleanup.defer(rig.dispose);
  const { buyer, terms, request } = rig;
  const seller = rig.seller();
  await rig.open();
  const a = request(1, '101');
  const b = request(2, '207');
  const sibling = request(3, '137');
  const rows = [a, b, sibling];
  for (const row of rows) {
    await buyer.beginBlocks(row, row.requestDigest);
    await seller.reserveBlocks(row, terms.buyerNodeId);
  }
  const release = buyer.releaseDeclinedTogether;
  assert.ok(release);
  function proof(row: SessionRequest) {
    const releasedDigest = seller.absentRequest?.(
      row.requestId,
    )?.releasedDigest;
    assert.ok(releasedDigest);
    return {
      request: row,
      absentRequestId: row.requestId,
      releasedDigest,
      snapshot: seller.snapshot(),
    };
  }
  return { cleanup, rig, buyer, seller, release, proof, a, b, sibling };
}

void test('H150 a group release is one durable transition bound to every original hold', async (t) => {
  const { cleanup, rig, buyer, seller, release, proof, a, b } = await setup(t);
  const before = buyer.snapshot();
  assert.equal(before.reservedAtomic, '445');
  for (const req of [a, b])
    assert.equal(await seller.releaseUnbilled?.(req.requestId), true);
  const first = proof(a);
  const second = proof(b);
  const { snapshot } = second;
  assert.equal(snapshot.reservedAtomic, '137');
  for (const rows of [
    [first],
    [first, first],
    [first, { ...second, request: { ...b, maxAtomic: '206' } }],
    [first, { ...second, absentRequestId: a.requestId }],
    [first, { ...second, releasedDigest: a.requestDigest }],
    [
      first,
      { ...second, snapshot: { ...snapshot, channelId: rig.terms.buyer } },
    ],
    [
      first,
      {
        ...second,
        snapshot: { ...snapshot, expiresAt: snapshot.expiresAt + 1 },
      },
    ],
    [first, { ...second, snapshot: { ...snapshot, cumulativeAtomic: '1' } }],
    [first, { ...second, snapshot: { ...snapshot, reservedAtomic: '136' } }],
    [first, second].map((row) => ({
      ...row,
      snapshot: { ...snapshot, reservedAtomic: '0' },
    })),
  ]) {
    await assert.rejects(release(rows), { code: SESSION_CODES.UNVERIFIED });
    assert.deepEqual(buyer.snapshot(), before);
  }
  await release([first, second]);
  assert.deepEqual(buyer.snapshot(), snapshot);
  await assert.rejects(release([first, second]), {
    code: SESSION_CODES.UNVERIFIED,
  });
  await buyer.dispose();
  const restored = await createBatchBuyer(rig.buyerOptions);
  cleanup.defer(() => restored.dispose());
  assert.deepEqual(restored.snapshot(), snapshot);
  assert.deepEqual(rig.calls, ['deposit']);
});

void test('H150 grouped proofs cannot discard a signed prefix even with matching remaining totals', async (t) => {
  const { rig, buyer, seller, release, proof, a, b } = await setup(t);
  const prefix = blockIntent(b, 0, '20');
  await seller.checkpoint(prefix);
  const voucher = await buyer.approveBlock(prefix, prefix.bill.chargedAtomic);
  await seller.acceptBlock(prefix, voucher, rig.terms.buyerNodeId);
  await buyer.acknowledgeBlock(prefix);
  assert.equal(await seller.releaseUnbilled?.(a.requestId), true);
  const before = buyer.snapshot();
  assert.equal(before.cumulativeAtomic, '20');
  const snapshot = { ...seller.snapshot(), reservedAtomic: '117' };
  const first = { ...proof(a), snapshot };
  const forged = {
    request: b,
    absentRequestId: b.requestId,
    releasedDigest: b.requestDigest,
    snapshot,
  };
  await assert.rejects(release([first, forged]), {
    code: SESSION_CODES.UNVERIFIED,
  });
  assert.deepEqual(buyer.snapshot(), before);
  assert.deepEqual(rig.calls, ['deposit']);
});
