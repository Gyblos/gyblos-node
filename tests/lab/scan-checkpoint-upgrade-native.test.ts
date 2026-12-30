import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import { reclaimInstruction, requestCloseInstruction } from 'x402-upto-metered';

import { canonicalJson } from '@gyblos/protocol';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { activityRig, GRACE_SECONDS } from '../support/channel-activity';

const EARLIER_VERSION = 1;

async function earlierCheckpoint(
  rig: Awaited<ReturnType<typeof activityRig>>,
  side: 'buyer' | 'seller',
) {
  const landed = rig.vm.history
    .signatures(rig.channelId)
    .filter((entry) => entry.err === null)
    .map((entry) => String(entry.signature));
  await writeFile(
    rig.paths[side].scan,
    JSON.stringify({
      version: EARLIER_VERSION,
      channelId: rig.channelId,
      terms: canonicalJson(rig.terms),
      scannedThrough: landed[0],
      openingTransaction: landed.at(-1),
    }),
    { mode: 0o600 },
  );
}

void test('a seller records an ended channel that an earlier version had already scanned past', async (t) => {
  const rig = await activityRig(t);
  await rig.activity.payOut(await rig.serve(1));
  await rig.vm.send([requestCloseInstruction(rig.vm.payer, rig.channelId)]);
  rig.advance(GRACE_SECONDS + 10);
  await rig.vm.send([rig.activity.seal(), await rig.activity.distribute()]);
  rig.vm.expire();
  await rig.vm.send([reclaimInstruction(rig.channelId, rig.terms.feePayer)]);
  await earlierCheckpoint(rig, 'seller');
  const closed = await rig.seller.close().catch(() => undefined);
  assert.equal(closed?.chargedAtomic, '40');
  assert.equal(rig.seller.snapshot().state, SESSION_STATES.CLOSED);
});

void test('a buyer records the seller close that an earlier version had already scanned past', async (t) => {
  const rig = await activityRig(t);
  await rig.activity.payOut(await rig.serve(1));
  await rig.serve(2);
  await rig.vm.send([requestCloseInstruction(rig.vm.payer, rig.channelId)]);
  const collected = await rig.poll(1);
  assert.ok(collected);
  await earlierCheckpoint(rig, 'buyer');
  assert.deepEqual(await rig.withdraw(2), collected.settled);
});
