import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';

import { channelPaths, reconciler, unsentRig } from './support/unsent-opening';

void test('an uncertain pool row with no journal request is cleared once the chain proves its refunded close', async (t) => {
  const rig = await unsentRig(t, false);
  const journal = JSON.parse(
    await readFile(channelPaths(rig.rig).state, 'utf8'),
  );
  await rig.rig.seller().open(JSON.stringify(journal.opening));
  await rig.rig.seller().close();
  const seller = rig.rig.terms.sellerNodeId;
  const entries = await inspectBatchPool(rig.pool, { includeLegacy: true });
  assert.equal(
    entries.find((entry) => entry.terms.sellerNodeId === seller)?.uncertain,
    true,
  );
  const reconcile = reconciler(rig.local.rpc, rig.release, rig.records);

  assert.equal(
    await reconcile(rig.pool, entries, {}, new AbortController().signal),
    true,
  );
  assert.equal(rig.released.length, 1);
  const after = (
    await inspectBatchPool(rig.pool, { includeLegacy: true })
  ).find((entry) => entry.terms.sellerNodeId === seller);
  assert.equal(after?.requestId, null);
  assert.equal(after?.uncertain, false);
  assert.equal((await rig.held.budget()).committedAtomic, '0');
});
