import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { withdrawBuyerChannel } from '@gyblos/node/buyer-withdraw-channel';
import {
  inspectBatchSession,
  recoverBatchBuyer,
  renewBatchSession,
} from '@gyblos/payments-upto/batch-session';

import { batchRecoveryRig } from './support/batch-recovery';
import { sessionRig } from './support/batch-session';
import { blockIntent } from './support/session-block-intent';

async function paidRig(t: TestContext) {
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.open();
  await rig.serve(1, '40');
  const { paths } = rig.buyerOptions;
  return {
    rig,
    paths,
    marked: async () => (await inspectBatchSession(paths))?.closedByOwner,
  };
}

void test('a close that the owner asked for stays in the journal until a question is answered', async (t) => {
  const { rig, marked } = await paidRig(t);
  assert.equal(await marked(), undefined);
  await rig.buyer.closedByOwner!();
  assert.equal(await marked(), true);
  const channelId = rig.buyer.snapshot().channelId!;
  await rig.buyer.begin(rig.request(2));
  assert.equal(await marked(), true);
  await rig.buyer.releaseDeclined!(channelId, rig.request(2), true);
  assert.equal(await marked(), true);
  await rig.serve(3, '40');
  assert.equal(await marked(), undefined);
});

void test('an answer paid in parts removes the mark of the owner with its last part', async (t) => {
  const { rig, marked } = await paidRig(t);
  await rig.buyer.closedByOwner!();
  const request = rig.request(2);
  await rig.buyer.beginBlocks(request);
  await rig.seller().reserveBlocks(request, rig.terms.buyerNodeId);
  for (const [index, charged] of ['10', '20'].entries()) {
    const intent = blockIntent(request, index, charged, index === 1, '40');
    await rig.seller().checkpoint(intent);
    const voucher = await rig.buyer.approveBlock(intent, charged);
    await rig.seller().acceptBlock(intent, voucher, rig.terms.buyerNodeId);
    assert.equal(await marked(), true);
    await rig.buyer.acknowledgeBlock(intent);
    assert.equal(await marked(), index === 1 ? undefined : true);
  }
});

void test('a channel that was never charged keeps no mark of its owner', async (t) => {
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.open();
  await rig.buyer.closedByOwner!();
  const stored = await inspectBatchSession(rig.buyerOptions.paths);
  assert.equal(stored?.closedByOwner, undefined);
});

void test('a question that was never answered is released after its owner asked to close the channel', async (t) => {
  const { rig, marked } = await paidRig(t);
  await rig.buyer.begin(rig.request(2));
  await rig.buyer.closedByOwner!();
  assert.equal(await rig.buyer.releaseAbandoned!(async () => true), true);
  assert.equal(rig.buyer.snapshot().reservedAtomic, '0');
  assert.equal(await marked(), true);
});

void test('a channel that its owner asked to close can still be retired, and the closed one keeps no mark', async (t) => {
  const { rig, paths, marked } = await paidRig(t);
  await rig.buyer.closedByOwner!();
  const expectedChannelId = rig.buyer.snapshot().channelId!;
  await rig.buyer.dispose();
  const { pending, ...previous } = JSON.parse(
    await readFile(paths.state, 'utf8'),
  );
  assert.equal(Object.keys(pending).length, 1);
  await renewBatchSession({
    paths,
    expectedChannelId,
    terms: { ...rig.terms, expiresAt: rig.terms.expiresAt + 1 },
    now: rig.now,
    observe: async () => assert.fail('a retired channel is not observed'),
    retire: true,
  });
  const { history } = JSON.parse(await readFile(paths.state, 'utf8'));
  assert.deepEqual(history, [{ ...previous, pending: {}, retired: true }]);
  assert.equal(await marked(), undefined);
});

for (const byOwner of [true, false])
  void test(`a withdrawal says that the owner closed the channel only when the owner asked for it (${byOwner})`, async (t) => {
    const rig = await batchRecoveryRig(t);
    const { channelId } = (await inspectBatchSession(rig.options.paths))!
      .snapshot;
    const result = byOwner
      ? await withdrawBuyerChannel({
          ...rig.options,
          environment: { GYBLOS_HOME: rig.financial.root },
          channelId,
        })
      : await recoverBatchBuyer(rig.options);
    assert.equal(result?.step, 'close-requested');
    const stored = await inspectBatchSession(rig.options.paths);
    assert.equal(stored?.closedByOwner, byOwner || undefined);
  });
