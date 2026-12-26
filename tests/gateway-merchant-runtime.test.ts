import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';

void test('the native seller recovers only an unfinished whole-batch invoice after a crash', async (t) => {
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.open();
  const request = rig.request(1);
  const peer = rig.terms.buyerNodeId;
  await rig.buyer.begin(request);
  await rig.seller().reserve(request, peer);
  assert.equal(await rig.seller().recoverBill?.(request.requestId), undefined);
  const issued = await rig.seller().finish(request.requestId, '40');
  await rig.restart();
  const seller = rig.seller();
  const recovered = await seller.recoverBill?.(request.requestId);
  assert.deepEqual(recovered, issued);
  assert.ok(recovered);
  recovered.chargedAtomic = '999';
  assert.deepEqual(await seller.recoverBill?.(request.requestId), issued);
  assert.equal(await seller.recoverBill?.(rig.request(2).requestId), undefined);
  await assert.rejects(seller.finish(request.requestId, '41'), {
    code: SESSION_CODES.BINDING,
  });
  const approved = await rig.buyer.approve(issued, '40');
  await seller.accept(issued, approved, peer);
  assert.equal(await seller.recoverBill?.(request.requestId), undefined);
  await rig.buyer.acknowledge(request.requestId);
  assert.equal((await seller.close()).chargedAtomic, '40');
});
