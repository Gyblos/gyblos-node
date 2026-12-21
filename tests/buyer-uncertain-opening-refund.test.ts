import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import {
  CHANNEL_WHEN_EXHAUSTED,
  type ChannelWhenExhausted,
} from '@gyblos/node/buyer-init-constants';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { channelPaths, reconciler, unsentRig } from './support/unsent-opening';

async function refund(t: test.TestContext) {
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
  return { rig, seller };
}

void test('an uncertain pool row with no journal request is cleared once the chain proves its refunded close', async (t) => {
  const { rig, seller } = await refund(t);
  assert.equal(rig.released.length, 1);
  const after = (
    await inspectBatchPool(rig.pool, { includeLegacy: true })
  ).find((entry) => entry.terms.sellerNodeId === seller);
  assert.equal(after?.requestId, null);
  assert.equal(after?.uncertain, false);
  assert.equal((await rig.held.budget()).committedAtomic, '0');
});

void test('a fully returned opening needs automatic policy and replacement authority before a new channel', async (t) => {
  const { rig, seller } = await refund(t);
  const { terms, root } = rig.rig;
  const decide = (
    replacementAuthorized: boolean,
    automaticChannels: boolean,
    whenExhausted: ChannelWhenExhausted,
  ) =>
    paidChannelEligibility(
      { GYBLOS_HOME: root },
      {
        payer: terms.buyer,
        network: terms.network,
        mint: terms.mint,
        nodeId: seller,
        owner: terms.owner,
        replacementAuthorized,
        renewalPolicy: {
          depositAtomic: terms.depositAtomic,
          automaticChannels,
          whenExhausted,
          ...(whenExhausted === CHANNEL_WHEN_EXHAUSTED.CONTINUE && {
            renewalBudgetAtomic: terms.depositAtomic,
          }),
        },
      },
      Date.now,
      async () =>
        assert.fail('the refunded channel needs no new chain observation'),
      new AbortController().signal,
    );
  const { CONTINUE, ASK, STOP } = CHANNEL_WHEN_EXHAUSTED;
  assert.equal((await decide(true, true, CONTINUE)).blocker, null);
  for (const [authorized, auto, mode] of [
    [false, true, CONTINUE],
    [true, false, CONTINUE],
    [true, true, ASK],
    [true, true, STOP],
  ] as const) {
    assert.equal(
      (await decide(authorized, auto, mode)).blocker,
      SESSION_CODES.OPENING_RETURNED,
    );
  }
});
