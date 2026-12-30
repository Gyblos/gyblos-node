import assert from 'node:assert/strict';
import { test } from 'node:test';

import { UPTO_HISTORY_LIMIT, UPTO_HISTORY_PAGES } from 'x402-upto-metered';

import { activityRig } from '../support/channel-activity';

void test('a buyer withdraws a channel it never used behind a history too long to list, once its opening expired', async (t) => {
  const rig = await activityRig(t);
  const before = await rig.vm.balance(rig.terms.buyer);
  await rig.activity.mention(UPTO_HISTORY_LIMIT * UPTO_HISTORY_PAGES + 1);
  rig.vm.expire();
  await rig.withdraw(3);
  assert.equal(
    await rig.vm.balance(rig.terms.buyer),
    before + BigInt(rig.terms.depositAtomic),
  );
});
