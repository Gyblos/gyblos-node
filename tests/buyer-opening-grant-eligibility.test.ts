import assert from 'node:assert/strict';
import { test } from 'node:test';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';

async function pinnedRig(t: test.TestContext) {
  const rig = await sessionRig({ depositAtomic: '20000' });
  t.after(rig.dispose);
  let reads = 0;
  const decide = (
    fundedChannelId: string,
    options: {
      nodeId?: string;
      maxAtomic?: string;
      replacementAuthorized?: boolean;
      replacementDepositAtomic?: string;
      status?: typeof SESSION_STATES.OPEN | typeof SESSION_STATES.CLOSED;
    } = {},
  ) =>
    paidChannelEligibility(
      { GYBLOS_HOME: rig.root },
      {
        payer: rig.terms.buyer,
        network: rig.terms.network,
        mint: rig.terms.mint,
        nodeId: options.nodeId ?? rig.terms.sellerNodeId,
        owner: rig.terms.owner,
        maxAtomic: options.maxAtomic ?? '200',
        replacementAuthorized: options.replacementAuthorized,
        ...(options.replacementDepositAtomic && {
          replacementDepositAtomic: options.replacementDepositAtomic,
        }),
        renewalPolicy: {
          depositAtomic: rig.terms.depositAtomic,
          fundedChannelId,
        },
      },
      rig.now,
      async () => {
        reads++;
        return options.status ?? SESSION_STATES.OPEN;
      },
      new AbortController().signal,
    );
  return { rig, decide, reads: () => reads };
}

void test('a usable pinned channel is reused without replacement authority', async (t) => {
  const { rig, decide, reads } = await pinnedRig(t);
  await rig.open();
  await rig.serve(1, '40');
  const channelId = rig.buyer.snapshot().channelId;
  assert.ok(channelId);
  const result = await decide(channelId);
  assert.equal(result.blocker, null);
  assert.equal(result.channelId, channelId);
  assert.equal(result.renewalDepositAtomic, undefined);
  assert.equal(reads(), 1);
});

void test('an armed grant makes a settled, expired or exhausted pinned channel eligible for one replacement', async (t) => {
  const { rig, decide, reads } = await pinnedRig(t);
  await rig.open();
  await rig.serve(1, '40');
  const channelId = rig.buyer.snapshot().channelId!;
  await rig.seller().close();
  const settled = await decide(channelId, {
    replacementAuthorized: true,
    replacementDepositAtomic: '15000',
    status: SESSION_STATES.CLOSED,
  });
  assert.equal(settled.blocker, null);
  assert.equal(settled.channelId, channelId);
  assert.equal(settled.renewalDepositAtomic, '15000');
  assert.equal(reads(), 1);
  rig.time(rig.terms.expiresAt + 1);
  const expired = await decide(channelId, {
    replacementAuthorized: true,
    replacementDepositAtomic: '15000',
  });
  assert.equal(expired.blocker, null);
  assert.equal(expired.renewalDepositAtomic, '15000');
  assert.equal(reads(), 1);
  rig.time(1_800_000_000_000);
  const exhausted = await decide(channelId, {
    maxAtomic: '19999',
    replacementAuthorized: true,
    replacementDepositAtomic: '19000',
  });
  assert.equal(exhausted.blocker, null);
  assert.equal(exhausted.renewalDepositAtomic, '19000');
  assert.equal(reads(), 2);
});

void test('without a grant the same pinned channels fail closed', async (t) => {
  const { rig, decide, reads } = await pinnedRig(t);
  await rig.open();
  await rig.serve(1, '40');
  const channelId = rig.buyer.snapshot().channelId!;
  await rig.seller().close();
  assert.equal(
    (await decide(channelId, { status: SESSION_STATES.CLOSED })).blocker,
    SESSION_CODES.CLOSED,
  );
  rig.time(rig.terms.expiresAt + 1);
  assert.equal((await decide(channelId)).blocker, SESSION_CODES.EXPIRED);
  rig.time(1_800_000_000_000);
  assert.equal(
    (await decide(channelId, { maxAtomic: '19999' })).blocker,
    SESSION_CODES.REPLACEMENT_REQUIRED,
  );
  assert.equal(reads(), 2);
});

void test('a grant never authorizes another seller or a deposit below the minimum', async (t) => {
  const { rig, decide, reads } = await pinnedRig(t);
  await rig.open();
  await rig.serve(1, '40');
  const channelId = rig.buyer.snapshot().channelId!;
  assert.equal(
    (
      await decide(channelId, {
        nodeId: '56'.repeat(32),
        replacementAuthorized: true,
        replacementDepositAtomic: '15000',
      })
    ).blocker,
    SESSION_CODES.REPLACEMENT_REQUIRED,
  );
  assert.equal(
    (
      await decide(channelId, {
        replacementAuthorized: true,
        replacementDepositAtomic: '5000',
      })
    ).blocker,
    null,
  );
  await rig.seller().close();
  assert.equal(
    (
      await decide(channelId, {
        replacementAuthorized: true,
        replacementDepositAtomic: '5000',
        status: SESSION_STATES.CLOSED,
      })
    ).blocker,
    SESSION_CODES.REPLACEMENT_REQUIRED,
  );
  assert.equal(reads(), 2);
});
