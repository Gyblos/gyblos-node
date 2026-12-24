import assert from 'node:assert/strict';
import { test } from 'node:test';

import { declinedKeyCharge } from '@gyblos/payments-upto/batch-session';
import type { SellerProof } from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';

async function abandonedRig() {
  const rig = await sessionRig();
  await rig.open();
  const request = rig.request(1);
  const ref = {
    ...request,
    executionDigest: request.requestDigest,
    sellerNodeId: rig.terms.sellerNodeId,
  };
  const charge = (binding = ref) =>
    declinedKeyCharge(
      rig.buyerOptions.paths,
      binding,
      {
        payer: rig.terms.buyer,
        mint: rig.terms.mint,
        network: rig.terms.network,
      },
      rig.terms.buyerNodeId,
    );
  return { rig, request, ref, charge };
}

for (const blocks of [true, false])
  void test(`an abandoned unbilled request is released and proves a zero key charge (blocks: ${blocks})`, async (t) => {
    const { rig, request, ref, charge } = await abandonedRig();
    t.after(rig.dispose);
    if (blocks) await rig.buyer.beginBlocks(request);
    else await rig.buyer.begin(request);
    assert.equal(await charge(), undefined);
    assert.equal(rig.buyer.snapshot().reservedAtomic, request.maxAtomic);
    assert.equal(await rig.buyer.releaseAbandoned!(async () => true), true);
    assert.equal(rig.buyer.snapshot().reservedAtomic, '0');
    assert.equal(await charge(), '0');
    assert.equal(
      await charge({ ...ref, sellerNodeId: '56'.repeat(32) }),
      undefined,
    );
    assert.equal(await rig.buyer.releaseAbandoned!(async () => true), false);
    await rig.serve(2, '40');
    assert.equal(rig.buyer.snapshot().cumulativeAtomic, '40');
  });

void test('a request with a durable bill is never released as abandoned', async (t) => {
  const { rig, request, charge } = await abandonedRig();
  t.after(rig.dispose);
  await rig.buyer.begin(request);
  await rig.seller().reserve(request, rig.terms.buyerNodeId);
  const bill = await rig.seller().finish(request.requestId, '40');
  await rig.buyer.approve(bill, '40');
  assert.equal(await rig.buyer.releaseAbandoned!(async () => true), false);
  assert.equal(await charge(), undefined);
  assert.equal(rig.buyer.snapshot().cumulativeAtomic, '40');
});

void test('an abandoned request is released only when the seller confirms it has not accepted it', async (t) => {
  const { rig, request } = await abandonedRig();
  t.after(rig.dispose);
  await rig.buyer.begin(request);
  const proofs: SellerProof[] = [];
  assert.equal(
    await rig.buyer.releaseAbandoned!(async (proof) => {
      proofs.push(proof);
      return false;
    }),
    false,
  );
  assert.deepEqual(proofs, [
    {
      channelId: rig.buyer.snapshot().channelId,
      requestId: request.requestId,
      cumulativeAtomic: '0',
    },
  ]);
  assert.equal(rig.buyer.snapshot().reservedAtomic, request.maxAtomic);
});
