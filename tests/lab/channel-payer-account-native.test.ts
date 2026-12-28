import assert from 'node:assert/strict';
import { test } from 'node:test';

import { reclaimInstruction, requestCloseInstruction } from 'x402-upto-metered';

import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { activityRig, GRACE_SECONDS } from '../support/channel-activity';

async function graceOver(rig: Awaited<ReturnType<typeof activityRig>>) {
  await rig.vm.send([requestCloseInstruction(rig.vm.payer, rig.channelId)]);
  rig.advance(GRACE_SECONDS + 10);
  return [rig.activity.seal(), await rig.activity.distribute()];
}

async function reclaim(rig: Awaited<ReturnType<typeof activityRig>>) {
  rig.vm.expire();
  await rig.vm.send([reclaimInstruction(rig.channelId, rig.terms.feePayer)]);
}

for (const how of ['closed', 'handed over'] as const)
  for (const reclaimed of [false, true])
    void test(`a seller that collected nothing records a charge of zero when the buyer token account is ${how} only during the distribution${reclaimed ? ' and the account is gone' : ''}`, async (t) => {
      const rig = await activityRig(t);
      await rig.serve(1, '400');
      await rig.activity.withoutBuyerAccount(await graceOver(rig), how);
      if (reclaimed) await reclaim(rig);
      const recorded = await rig.seller.close();
      assert.equal(recorded.chargedAtomic, '0');
      assert.equal(recorded.refundedAtomic, null);
      assert.equal(await rig.vm.balance(rig.terms.payTo), 0n);
      assert.equal(rig.seller.snapshot().state, SESSION_STATES.CLOSED);
    });

for (const { charge, donated } of [
  { charge: '1000', donated: 7n },
  { charge: '1000', donated: 1000n },
  { charge: '400', donated: 600n },
])
  void test(`tokens given to a channel (${donated}) change neither record of a charge of ${charge} after the account is gone`, async (t) => {
    const rig = await activityRig(t);
    await rig.activity.payOut(await rig.serve(1, charge));
    await rig.activity.donate(donated);
    await rig.vm.send(await graceOver(rig));
    await reclaim(rig);
    const collected = await rig.seller.close().catch(() => undefined);
    const recorded = await rig.withdraw(1);
    for (const settled of [collected, recorded]) {
      assert.equal(settled?.chargedAtomic, charge);
      assert.equal(settled.refundedAtomic, String(1000 - Number(charge)));
    }
  });
