import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { sellerChannel } from '@gyblos/node/buyer-pool-return';
import {
  createBatchBuyer,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';
import {
  OPENING_STATUS,
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { adoptedPool } from './support/adopted-pool';
import { sessionRig } from './support/batch-session';

async function stopRig(t: test.TestContext) {
  const rig = await sessionRig();
  t.after(rig.dispose);
  let reads = 0;
  const decide = (nodeId = rig.terms.sellerNodeId) =>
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
          whenExhausted: CHANNEL_WHEN_EXHAUSTED.STOP,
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

void test('stop mode uses an open channel and refuses an authorized switch to another seller before observing escrow', async (t) => {
  const { rig, decide, reads } = await stopRig(t);
  await rig.open();
  await rig.serve(1, '40');
  assert.ok(rig.buyer.snapshot().channelId);
  assert.equal((await decide()).blocker, null);
  assert.equal(reads(), 1);
  assert.equal(
    (await decide('56'.repeat(32))).blocker,
    SESSION_CODES.REPLACEMENT_REQUIRED,
  );
  assert.equal(reads(), 1);
});

void test('stop mode without a stored channel requires a replacement', async (t) => {
  const { decide, reads } = await stopRig(t);
  assert.equal((await decide()).blocker, SESSION_CODES.REPLACEMENT_REQUIRED);
  assert.equal(reads(), 0);
});

void test('an uncertain opening in stop mode stays uncertain instead of asking for a replacement', async (t) => {
  const { rig, decide, reads } = await stopRig(t);
  await rig.buyer.dispose();
  const buyer = await createBatchBuyer({
    ...rig.buyerOptions,
    openingStatus: async () => OPENING_STATUS.PRESENT,
  });
  t.after(buyer.dispose);
  await buyer.open();
  assert.equal(await buyer.openingRecovery?.claim(), true);
  assert.equal((await decide()).blocker, SESSION_CODES.STATUS_UNKNOWN);
  assert.equal(reads(), 0);
});

void test('a settled legacy channel of another seller does not block opening a channel with a new seller', async (t) => {
  const { f, buyer, signal } = await adoptedPool(t, []);
  await buyer.returnExpired(signal);
  f.a.time(f.a.terms.expiresAt + 1);
  await f.a.seller().close();
  await buyer.returnExpired(signal);
  await buyer.reconcile(signal);
  const eligibility = await paidChannelEligibility(
    { GYBLOS_HOME: join(f.a.root, 'multi') },
    {
      payer: f.a.terms.buyer,
      network: f.a.terms.network,
      mint: f.a.terms.mint,
      nodeId: f.b.terms.sellerNodeId,
      owner: f.b.terms.owner,
      renewalPolicy: {
        depositAtomic: f.b.terms.depositAtomic,
        whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
      },
    },
    f.a.now,
    async () => SESSION_STATES.CLOSED,
    signal,
  );
  assert.equal(eligibility.blocker, null);
});

void test('a closed channel of another seller without a recorded settlement still blocks a new seller', async (t) => {
  const { f } = await adoptedPool(t, []);
  const open = await inspectBatchSession(f.paths.legacy);
  assert.ok(open);
  const closed = {
    ...open,
    snapshot: { ...open.snapshot, state: SESSION_STATES.CLOSED },
  };
  assert.equal(sellerChannel(closed, f.b.terms.sellerNodeId), closed);
});
