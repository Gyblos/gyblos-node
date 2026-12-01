import assert from 'node:assert/strict';
import { test } from 'node:test';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import { createBatchBuyer } from '@gyblos/payments-upto/batch-session';
import {
  OPENING_STATUS,
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';

async function pinnedRig(t: test.TestContext) {
  const rig = await sessionRig();
  t.after(rig.dispose);
  let reads = 0;
  const decide = (fundedChannelId: string, nodeId = rig.terms.sellerNodeId) =>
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
  return { rig, decide, reads: () => reads };
}

void test('an existing-channel-only pin refuses an authorized switch and any other channel before observing escrow', async (t) => {
  const { rig, decide, reads } = await pinnedRig(t);
  await rig.open();
  await rig.serve(1, '40');
  const channelId = rig.buyer.snapshot().channelId;
  assert.ok(channelId);
  assert.equal((await decide(channelId)).blocker, null);
  assert.equal(reads(), 1);
  for (const [pin, nodeId] of [
    [channelId, '56'.repeat(32)],
    [rig.terms.payTo, rig.terms.sellerNodeId],
  ] as const)
    assert.equal(
      (await decide(pin, nodeId)).blocker,
      SESSION_CODES.REPLACEMENT_REQUIRED,
    );
  assert.equal(reads(), 1);
});

void test('an existing-channel-only pin without a stored channel requires a replacement', async (t) => {
  const { rig, decide, reads } = await pinnedRig(t);
  assert.equal(
    (await decide(rig.terms.payTo)).blocker,
    SESSION_CODES.REPLACEMENT_REQUIRED,
  );
  assert.equal(reads(), 0);
});

void test('an opening outside the pin stays uncertain instead of asking for a replacement', async (t) => {
  const { rig, decide, reads } = await pinnedRig(t);
  await rig.buyer.dispose();
  const buyer = await createBatchBuyer({
    ...rig.buyerOptions,
    openingStatus: async () => OPENING_STATUS.PRESENT,
  });
  t.after(buyer.dispose);
  await buyer.open();
  assert.equal(await buyer.openingRecovery?.claim(), true);
  assert.equal(
    (await decide(rig.terms.payTo)).blocker,
    SESSION_CODES.STATUS_UNKNOWN,
  );
  assert.equal(reads(), 0);
});
