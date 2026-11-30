import assert from 'node:assert/strict';
import { test } from 'node:test';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';

void test('an existing-channel-only pin refuses an authorized switch and any other channel before observing escrow', async (t) => {
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.open();
  await rig.serve(1, '40');
  const channelId = rig.buyer.snapshot().channelId;
  assert.ok(channelId);
  let reads = 0;
  const decide = (fundedChannelId: string, nodeId: string) =>
    paidChannelEligibility(
      { GYBLOS_HOME: rig.root },
      {
        payer: rig.terms.buyer,
        network: rig.terms.network,
        mint: rig.terms.mint,
        nodeId,
        owner: rig.terms.owner,
        replacementAuthorized: true,
        renewalPolicy: {
          depositAtomic: rig.terms.depositAtomic,
          fundedChannelId,
        },
      },
      rig.now,
      async () => {
        reads++;
        return SESSION_STATES.OPEN;
      },
      new AbortController().signal,
    );
  const seller = rig.terms.sellerNodeId;
  assert.equal((await decide(channelId, seller)).blocker, null);
  assert.equal(reads, 1);
  for (const [pin, nodeId] of [
    [channelId, '56'.repeat(32)],
    [rig.terms.payTo, seller],
  ] as const)
    assert.equal(
      (await decide(pin, nodeId)).blocker,
      SESSION_CODES.REPLACEMENT_REQUIRED,
    );
  assert.equal(reads, 1);
});
