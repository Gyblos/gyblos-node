import assert from 'node:assert/strict';
import { test } from 'node:test';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';

const CONTINUE = {
  depositAtomic: '10000',
  renewalBudgetAtomic: '50000',
  whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
};

async function settledLegacy(rig: Awaited<ReturnType<typeof sessionRig>>) {
  const channelId = rig.buyer.snapshot().channelId!;
  await rig.buyer.reconcile(async () => ({
    channelId,
    chargedAtomic: '0',
    refundedAtomic: rig.terms.depositAtomic,
    transaction: 'synthetic-confirmed-close',
  }));
}

async function blockerFor(rig: Awaited<ReturnType<typeof sessionRig>>) {
  const result = await paidChannelEligibility(
    { GYBLOS_HOME: rig.root },
    {
      payer: rig.terms.buyer,
      network: rig.terms.network,
      mint: rig.terms.mint,
      nodeId: rig.terms.sellerNodeId,
      owner: rig.terms.owner,
      renewalPolicy: CONTINUE,
    },
    rig.now,
    async () => assert.fail('a settled legacy channel is not observed'),
    new AbortController().signal,
  );
  return result.blocker;
}

void test('a settled legacy channel whose last voucher was not claimed is closed, not unknown', async (t) => {
  const rig = await sessionRig({ depositAtomic: '10000' });
  t.after(rig.dispose);
  await rig.open();
  await rig.serve(1, '40');
  await settledLegacy(rig);
  assert.equal(await blockerFor(rig), SESSION_CODES.CLOSED);
});

void test('a settled legacy channel with an answer the buyer never acknowledged is closed, not unknown', async (t) => {
  const rig = await sessionRig({ depositAtomic: '10000' });
  t.after(rig.dispose);
  await rig.open();
  const pending = rig.request(1);
  await rig.buyer.begin(pending);
  await rig.seller().reserve(pending, rig.terms.buyerNodeId);
  const bill = await rig.seller().finish(pending.requestId, '40');
  await rig.buyer.approve(bill, '40');
  await settledLegacy(rig);
  assert.equal(await blockerFor(rig), SESSION_CODES.CLOSED);
});
