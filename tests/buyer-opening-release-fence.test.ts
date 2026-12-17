import assert from 'node:assert/strict';
import { test } from 'node:test';

import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';

import { reconciler, REQUEST_ID, unsentRig } from './support/unsent-opening';

const LATER_REQUEST_ID = '22'.repeat(16);

void test('an absence release does not clear a request begun after the opening was read', async (t) => {
  const rig = await unsentRig(t, true);
  const seller = rig.rig.terms.sellerNodeId;
  assert.equal(await rig.held.resolve(seller, REQUEST_ID), true);
  const read = await inspectBatchPool(rig.pool, { includeLegacy: true });
  await rig.held.begin(seller, LATER_REQUEST_ID);
  const probe = reconciler(rig.local.rpc, rig.release, rig.records);
  await probe(rig.pool, read, { nodeId: seller }, new AbortController().signal);
  const live = (await rig.held.list()).find(
    (row) => row.terms.sellerNodeId === seller,
  );
  assert.equal(live?.requestId, LATER_REQUEST_ID);
  assert.equal(live?.uncertain, true);
});
