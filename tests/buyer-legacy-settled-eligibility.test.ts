import assert from 'node:assert/strict';
import { test } from 'node:test';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import {
  openBatchBuyerPool,
  poolSellerDeposit,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';
import { observedSettlement } from './support/settlement-observation';

async function poolAllowsSellerDeposit(
  ...args: Parameters<typeof poolSellerDeposit>
) {
  return (await poolSellerDeposit(...args)).allowed;
}

const CONTINUE = {
  depositAtomic: '10000',
  renewalBudgetAtomic: '50000',
  whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
};
const OTHER = 'ab'.repeat(32);

async function settledLegacy(rig: Awaited<ReturnType<typeof sessionRig>>) {
  const channelId = rig.buyer.snapshot().channelId!;
  await rig.buyer.reconcile(async () =>
    observedSettlement(rig.buyerOptions.paths, {
      channelId,
      chargedAtomic: '0',
      refundedAtomic: rig.terms.depositAtomic,
      transaction: 'synthetic-confirmed-close',
    }),
  );
}

async function unacknowledgedLegacy() {
  const rig = await sessionRig({ depositAtomic: '10000' });
  await rig.open();
  const pending = rig.request(1);
  await rig.buyer.begin(pending);
  await rig.seller().reserve(pending, rig.terms.buyerNodeId);
  const bill = await rig.seller().finish(pending.requestId, '40');
  await rig.buyer.approve(bill, '40');
  await settledLegacy(rig);
  return rig;
}

async function blockerFor(
  rig: Awaited<ReturnType<typeof sessionRig>>,
  nodeId = rig.terms.sellerNodeId,
) {
  const result = await paidChannelEligibility(
    { GYBLOS_HOME: rig.root },
    {
      payer: rig.terms.buyer,
      network: rig.terms.network,
      mint: rig.terms.mint,
      nodeId,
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
  const rig = await unacknowledgedLegacy();
  t.after(rig.dispose);
  assert.equal(await blockerFor(rig), SESSION_CODES.CLOSED);
});

void test('a settled legacy channel never blocks a seller that has no channel', async (t) => {
  const rig = await unacknowledgedLegacy();
  t.after(rig.dispose);
  assert.equal(await blockerFor(rig, OTHER), null);
});

async function legacyBudget(rig: Awaited<ReturnType<typeof sessionRig>>) {
  const pool = await openBatchBuyerPool({
    paths: batchPoolPathsIn({ GYBLOS_HOME: rig.root }),
    totalDepositAtomic: '10000',
    now: rig.now,
    backend: async () => {
      throw new Error('not required');
    },
  });
  try {
    return await pool.budget();
  } finally {
    await pool.dispose();
  }
}

void test('a settled legacy channel with an unacknowledged answer releases its refunded deposit from the pool budget', async (t) => {
  const rig = await unacknowledgedLegacy();
  t.after(rig.dispose);
  assert.deepEqual(await legacyBudget(rig), {
    committedAtomic: '0',
    availableAtomic: '10000',
  });
});

void test('a settled legacy channel with an unacknowledged answer does not stop a new seller at the spending limit', async (t) => {
  const rig = await unacknowledgedLegacy();
  t.after(rig.dispose);
  assert.equal(
    await poolAllowsSellerDeposit(
      batchPoolPathsIn({ GYBLOS_HOME: rig.root }),
      OTHER,
      '10000',
      '10000',
    ),
    true,
  );
});

void test('a legacy channel the chain has not settled keeps its deposit in the pool budget', async (t) => {
  const rig = await sessionRig({ depositAtomic: '10000' });
  t.after(rig.dispose);
  await rig.open();
  const pending = rig.request(1);
  await rig.buyer.begin(pending);
  await rig.seller().reserve(pending, rig.terms.buyerNodeId);
  const bill = await rig.seller().finish(pending.requestId, '40');
  await rig.buyer.approve(bill, '40');
  assert.deepEqual(await legacyBudget(rig), {
    committedAtomic: '10000',
    availableAtomic: '0',
  });
});
