import assert from 'node:assert/strict';
import { test } from 'node:test';

import { requestCloseInstruction, UPTO_HISTORY_LIMIT } from 'x402-upto-metered';

import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import {
  activityRig,
  GRACE_SECONDS,
  type ChannelActivity,
} from '../support/channel-activity';

const FUNDS = 100_000n;
const EVIDENCE_READS = 32;
const SEVERAL_PAGES = 3 * UPTO_HISTORY_LIMIT + 30;

const cases: {
  name: string;
  deposited?: number;
  activity: (activity: ChannelActivity) => Promise<void>;
}[] = [
  { name: 'nothing else', activity: async () => {} },
  {
    name: 'a deposit above the agreed one',
    deposited: 1,
    activity: (activity) => activity.topUp(1n),
  },
  {
    name: 'tokens sent straight to its token account',
    activity: (activity) => activity.tokensToEscrow(),
  },
  {
    name: 'more transactions than one check reads',
    activity: (activity) => activity.mention(EVIDENCE_READS + 8),
  },
  {
    name: 'more transactions than several listing pages',
    activity: (activity) => activity.mention(SEVERAL_PAGES),
  },
];

for (const { name, activity, deposited = 0 } of cases) {
  void test(`a seller serves and collects a channel with ${name}`, async (t) => {
    const rig = await activityRig(t);
    await rig.serve(1);
    await activity(rig.activity);
    await rig.serve(2);
    await rig.vm.send([requestCloseInstruction(rig.vm.payer, rig.channelId)]);
    const collected = await rig.poll(1);
    assert.equal(collected?.settled.chargedAtomic, '80');
    assert.equal(collected.settled.refundedAtomic, String(920 + deposited));
    assert.equal(rig.seller.snapshot().state, SESSION_STATES.CLOSED);
    assert.equal(await rig.vm.balance(rig.terms.payTo), 76n);
  });

  void test(`a buyer withdraws a channel with ${name}`, async (t) => {
    const rig = await activityRig(t);
    await rig.serve(1);
    await activity(rig.activity);
    assert.equal(await rig.status(), SESSION_STATES.OPEN);
    const before = await rig.vm.balance(rig.terms.buyer);
    const settled = await rig.withdraw(3);
    assert.equal(settled?.chargedAtomic, '0');
    assert.equal(
      settled.refundedAtomic,
      String(Number(rig.terms.depositAtomic) + deposited),
    );
    assert.ok((await rig.vm.balance(rig.terms.buyer)) >= before + 1000n);
  });
}

void test('a deposit above the agreed one returns to the buyer in full', async (t) => {
  const rig = await activityRig(t);
  await rig.serve(1);
  await rig.activity.topUp(700n);
  await rig.vm.send([requestCloseInstruction(rig.vm.payer, rig.channelId)]);
  const collected = await rig.poll(1);
  assert.equal(collected?.settled.chargedAtomic, '40');
  assert.equal(collected.settled.refundedAtomic, '1660');
  assert.equal(await rig.vm.balance(rig.terms.buyer), FUNDS - 40n);
});

void test('a deposit below the agreed one is still refused', async (t) => {
  const rig = await activityRig(t);
  await rig.serve(1);
  await rig.chain.snapshotAccount(rig.channelId);
  rig.chain.patchAccountData(rig.channelId, (data) => {
    const deposit = Buffer.alloc(8);
    deposit.writeBigUInt64LE(BigInt(rig.terms.depositAtomic));
    const at = data.indexOf(deposit);
    assert.notEqual(at, -1);
    data.writeBigUInt64LE(BigInt(rig.terms.depositAtomic) - 1n, at);
  });
  rig.chain.freezeAccount(rig.channelId);
  const sends = rig.vm.sends();
  await assert.rejects(rig.seller.tick(), {
    code: 'PAYMENT_SESSION_UNVERIFIED',
  });
  assert.equal(rig.vm.sends(), sends);
});

void test('a seller is paid when the buyer closes its own token account first', async (t) => {
  const rig = await activityRig(t);
  await rig.serve(1);
  await rig.activity.closeBuyerAccount();
  await rig.vm.send([requestCloseInstruction(rig.vm.payer, rig.channelId)]);
  const collected = await rig.poll(2);
  assert.equal(collected?.settled.chargedAtomic, '40');
  assert.equal(rig.seller.snapshot().state, SESSION_STATES.CLOSED);
  assert.equal(await rig.vm.balance(rig.terms.payTo), 38n);
});

void test('a buyer finds the seller close behind a long history, a bounded part per check', async (t) => {
  const rig = await activityRig(t);
  await rig.serve(1);
  await rig.activity.mention(2 * EVIDENCE_READS);
  await rig.vm.send([requestCloseInstruction(rig.vm.payer, rig.channelId)]);
  assert.ok(await rig.poll(1));
  await rig.activity.mention(UPTO_HISTORY_LIMIT);
  const calls = rig.chain.calls.length;
  const settled = await rig.withdraw(4);
  assert.equal(settled?.chargedAtomic, '40');
  assert.equal(settled.refundedAtomic, '960');
  assert.ok(rig.chain.calls.length - calls < 5 * 3 * EVIDENCE_READS);
});

for (const early of [0, 2 * EVIDENCE_READS]) {
  void test(`a seller frees an unused channel the buyer already withdrew behind a long history (${early} before the opening)`, async (t) => {
    const rig = await activityRig(t, (activity) => activity.mention(early));
    await rig.activity.mention(2 * EVIDENCE_READS);
    await rig.vm.send([requestCloseInstruction(rig.vm.payer, rig.channelId)]);
    rig.advance(GRACE_SECONDS + 10);
    const otherWallet = await rig.activity.otherWallet(5n);
    await rig.vm.send([
      rig.activity.seal(),
      await rig.activity.distribute(),
      await rig.activity.transfer(otherWallet, rig.terms.payTo, 1n),
      await rig.activity.transfer(otherWallet, rig.terms.buyer, 1n),
    ]);
    const collected = await rig.poll(8);
    assert.equal(collected?.settled.chargedAtomic, '0');
    assert.equal(rig.seller.snapshot().state, SESSION_STATES.CLOSED);
  });
}

void test('a buyer accepts its refund when another wallet distributes with extra transfers', async (t) => {
  const rig = await activityRig(t);
  await rig.serve(1);
  await rig.vm.send([requestCloseInstruction(rig.vm.payer, rig.channelId)]);
  rig.advance(GRACE_SECONDS + 10);
  const otherWallet = await rig.activity.otherWallet(5n);
  await rig.vm.send([
    rig.activity.seal(),
    await rig.activity.distribute(),
    await rig.activity.transfer(otherWallet, rig.terms.payTo, 1n),
    await rig.activity.transfer(otherWallet, rig.terms.buyer, 1n),
  ]);
  const settled = await rig.withdraw(1);
  assert.equal(settled?.chargedAtomic, '0');
  assert.equal(settled.refundedAtomic, '1000');
});

void test('tokens sent to a channel after its distribution do not reopen it', async (t) => {
  const rig = await activityRig(t);
  await rig.serve(1);
  await rig.vm.send([requestCloseInstruction(rig.vm.payer, rig.channelId)]);
  assert.ok(await rig.poll(1));
  await rig.activity.tokensToEscrow();
  const settled = await rig.withdraw(1);
  assert.equal(settled?.chargedAtomic, '40');
  assert.equal(settled.refundedAtomic, '960');
});
