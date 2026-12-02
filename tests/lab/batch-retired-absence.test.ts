import assert from 'node:assert/strict';
import test from 'node:test';

import {
  inspectBatchSession,
  renewBatchSession,
} from '@gyblos/payments-upto/batch-session';

import { batchAbsenceRig } from '../support/batch-absence';

void test('a replacement opening proven never to land can be prepared again for a seller with a retired channel', async (t) => {
  const rig = await batchAbsenceRig(t);
  rig.financial.vm.expire();
  assert.equal((await rig.recover())[0]?.notCreated, true);
  const record = await rig.read();
  const previous = structuredClone(record);
  const channelId = record.terms.payTo;
  previous.opening.voucher.channelId = channelId;
  if (previous.voucher) previous.voucher.channelId = channelId;
  const retired = {
    ...previous,
    channelId,
    state: 'open',
    pending: {},
    retired: true,
    terms: { ...record.terms, expiresAt: record.terms.expiresAt - 1 },
  };
  await rig.write({ ...record, version: 3, history: [retired] });
  const paths = rig.options.paths.legacy;
  const stored = await inspectBatchSession(paths);
  assert.equal(stored?.notCreated, true);
  assert.deepEqual(stored?.retiredSellerNodeIds, [record.terms.sellerNodeId]);
  await renewBatchSession({
    paths,
    expectedChannelId: record.channelId,
    terms: { ...record.terms, expiresAt: record.terms.expiresAt + 1 },
    now: rig.options.now,
    observe: async () => assert.fail('An unfunded opening is not observed'),
    totalBudgetAtomic: record.terms.depositAtomic,
  });
  const renewed = await inspectBatchSession(paths);
  assert.equal(renewed?.terms.expiresAt, record.terms.expiresAt + 1);
  assert.deepEqual(renewed?.retiredSellerNodeIds, [record.terms.sellerNodeId]);
});
