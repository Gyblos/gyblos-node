import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { getTransferSolInstruction } from '@solana-program/system';
import { getCreateAssociatedTokenIdempotentInstructionAsync } from '@solana-program/token';
import { address, lamports } from '@solana/kit';
import { reclaimInstruction, requestCloseInstruction } from 'x402-upto-metered';

import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { activityRig, GRACE_SECONDS } from '../support/channel-activity';

const FUNDS = 100_000n;

for (const deposit of [0n, 7n]) {
  const name = `an early payout${deposit ? ' and a larger deposit' : ''}`;

  void test(`a seller keeps serving and collecting a channel after ${name}`, async (t) => {
    const rig = await activityRig(t);
    const voucher = await rig.serve(1);
    if (deposit) await rig.activity.topUp(deposit);
    await rig.activity.payOut(voucher);
    assert.equal(await rig.vm.balance(rig.terms.payTo), 38n);
    assert.equal(await rig.seller.observeSettlement?.(), undefined);
    assert.equal(rig.seller.snapshot().state, SESSION_STATES.OPEN);
    await rig.serve(2);
    await rig.vm.send([requestCloseInstruction(rig.vm.payer, rig.channelId)]);
    const collected = await rig.poll(1);
    assert.equal(collected?.settled.chargedAtomic, '80');
    assert.equal(collected.settled.refundedAtomic, String(920n + deposit));
    assert.equal(rig.seller.snapshot().state, SESSION_STATES.CLOSED);
    assert.equal(await rig.vm.balance(rig.terms.payTo), 76n);
    assert.equal(await rig.vm.balance(rig.terms.buyer), FUNDS - 80n);
  });

  void test(`a buyer withdraws the rest of a channel after ${name}`, async (t) => {
    const rig = await activityRig(t);
    const voucher = await rig.serve(1);
    if (deposit) await rig.activity.topUp(deposit);
    await rig.activity.payOut(voucher);
    await rig.serve(2);
    const settled = await rig.withdraw(3);
    assert.equal(settled?.chargedAtomic, '40');
    assert.equal(settled.refundedAtomic, String(960n + deposit));
    assert.equal(await rig.vm.balance(rig.terms.buyer), FUNDS - 40n);
  });
}

async function closedAfterEarlyPayout(t: TestContext) {
  const rig = await activityRig(t);
  const voucher = await rig.serve(1);
  await rig.activity.topUp(7n);
  await rig.activity.payOut(voucher);
  await rig.serve(2);
  assert.equal((await rig.seller.close()).chargedAtomic, '80');
  return rig;
}

void test('a failed account read leaves the charge unrecorded until the next check', async (t) => {
  const rig = await closedAfterEarlyPayout(t);
  let reads = 0;
  rig.chain.beforeAccountRead(async () => {
    if (++reads === 2) throw new Error('Synthetic account read lost');
  });
  await assert.rejects(rig.withdraw(1));
  assert.equal(reads, 2);
  const settled = await rig.withdraw(1);
  assert.equal(settled?.chargedAtomic, '80');
  assert.equal(settled.refundedAtomic, '927');
});

void test('an account that disagrees with the refund records no charge', async (t) => {
  const rig = await closedAfterEarlyPayout(t);
  await rig.chain.snapshotAccount(rig.channelId);
  rig.chain.patchAccountData(rig.channelId, (data) => {
    const settled = Buffer.alloc(8);
    settled.writeBigUInt64LE(80n);
    const at = data.indexOf(settled);
    assert.notEqual(at, -1);
    data.writeBigUInt64LE(0n, at);
  });
  rig.chain.freezeAccount(rig.channelId);
  await assert.rejects(rig.withdraw(1), { code: SESSION_CODES.UNVERIFIED });
});

void test('a seller that collected nothing records a charge of zero, never the signed total', async (t) => {
  const rig = await activityRig(t);
  await rig.serve(1, rig.terms.depositAtomic);
  await rig.activity.closeBuyerAccount();
  await rig.vm.send([requestCloseInstruction(rig.vm.payer, rig.channelId)]);
  rig.advance(GRACE_SECONDS + 10);
  await rig.vm.send([rig.activity.seal(), await rig.activity.distribute()]);
  const collected = await rig.poll(1);
  assert.equal(collected?.settled.chargedAtomic, '0');
  assert.equal(collected.settled.refundedAtomic, null);
  assert.equal(await rig.vm.balance(rig.terms.payTo), 0n);
  assert.equal(rig.seller.snapshot().state, SESSION_STATES.CLOSED);
});

async function reclaimedAfterGrace(
  rig: Awaited<ReturnType<typeof activityRig>>,
) {
  await rig.vm.send([requestCloseInstruction(rig.vm.payer, rig.channelId)]);
  rig.advance(GRACE_SECONDS + 10);
  await rig.vm.send([rig.activity.seal(), await rig.activity.distribute()]);
  rig.vm.expire();
  await rig.vm.send([reclaimInstruction(rig.channelId, rig.terms.feePayer)]);
}

void test('both sides record a fully collected channel after the account is reclaimed', async (t) => {
  const rig = await activityRig(t);
  const { depositAtomic } = rig.terms;
  await rig.activity.payOut(await rig.serve(1, depositAtomic));
  await reclaimedAfterGrace(rig);
  assert.equal(await rig.vm.balance(rig.terms.buyer), FUNDS - 1000n);
  const collected = await rig.poll(1);
  const recorded = await rig.withdraw(1);
  for (const settled of [collected?.settled, recorded]) {
    assert.equal(settled?.chargedAtomic, depositAtomic);
    assert.equal(settled.refundedAtomic, '0');
  }
});

void test('a seller paid for one answer never records the signed total after the account is reclaimed', async (t) => {
  const rig = await activityRig(t);
  const voucher = await rig.serve(1, '2');
  await rig.serve(2, '998');
  await rig.activity.closeBuyerAccount();
  await rig.activity.settle(voucher);
  await reclaimedAfterGrace(rig);
  const collected = await rig.poll(1);
  assert.equal(collected?.settled.chargedAtomic, '0');
  assert.equal(collected.settled.refundedAtomic, null);
  assert.equal(await rig.vm.balance(rig.terms.payTo), 1n);
  assert.equal(rig.seller.snapshot().state, SESSION_STATES.CLOSED);
});

for (const { name, charges, topUp } of [
  { name: 'half the deposit', charges: ['500', '500'] },
  { name: 'the whole deposit', charges: ['1000'] },
  { name: 'part of a larger deposit', charges: ['40', '40'], topUp: 7n },
])
  void test(`a seller records its own close after an early payout of ${name} and the account is gone`, async (t) => {
    const rig = await activityRig(t);
    const [first = '', ...rest] = charges;
    const voucher = await rig.serve(1, first);
    if (topUp) await rig.activity.topUp(topUp);
    await rig.activity.payOut(voucher);
    for (const [index, charge] of rest.entries())
      await rig.serve(index + 2, charge);
    rig.vm.expire();
    const settled = await rig.seller.close();
    assert.equal(await rig.vm.accountInfo(rig.channelId, rig.vm.network), null);
    const signed = charges.reduce((total, charge) => total + Number(charge), 0);
    assert.equal(settled.chargedAtomic, String(signed));
    assert.equal(rig.seller.snapshot().state, SESSION_STATES.CLOSED);
  });

void test('a payout of two open channels marks neither as collected', async (t) => {
  const first = await activityRig(t);
  const second = await first.another();
  await first.activity.settle(await first.serve(1));
  await second.activity.settle(await second.serve(1));
  await first.vm.send([
    await first.activity.distribute(),
    await second.activity.distribute(),
  ]);
  for (const rig of [first, second]) {
    assert.equal(await rig.seller.observeSettlement?.(), undefined);
    assert.equal(rig.seller.snapshot().state, SESSION_STATES.OPEN);
    await rig.vm.send([requestCloseInstruction(rig.vm.payer, rig.channelId)]);
    assert.equal((await rig.poll(1))?.settled.chargedAtomic, '40');
  }
  assert.equal(await first.vm.balance(first.terms.payTo), 76n);
});

void test('two channels distributed together each record their own amounts', async (t) => {
  const first = await activityRig(t);
  const second = await first.another();
  await first.activity.payOut(await first.serve(1));
  const rigs = [first, second];
  for (const rig of rigs)
    await rig.vm.send([requestCloseInstruction(rig.vm.payer, rig.channelId)]);
  first.advance(GRACE_SECONDS + 10);
  await first.vm.send(rigs.map((rig) => rig.activity.seal()));
  await first.vm.send([
    await first.activity.distribute(),
    await second.activity.distribute(),
  ]);
  const settled = await Promise.all(rigs.map((rig) => rig.withdraw(1)));
  assert.deepEqual(
    settled.map((found) => [found?.chargedAtomic, found?.refundedAtomic]),
    [
      ['40', '960'],
      ['0', '1000'],
    ],
  );
});

void test('a distribution is recorded when its transaction recreates the channel token account', async (t) => {
  const rig = await activityRig(t);
  await rig.vm.send([requestCloseInstruction(rig.vm.payer, rig.channelId)]);
  rig.advance(GRACE_SECONDS + 10);
  await rig.vm.send([
    rig.activity.seal(),
    await rig.activity.distribute(),
    await getCreateAssociatedTokenIdempotentInstructionAsync({
      payer: rig.vm.feePayer,
      owner: address(rig.channelId),
      mint: address(rig.terms.mint),
    }),
  ]);
  assert.equal((await rig.poll(1))?.settled.chargedAtomic, '0');
  assert.equal((await rig.withdraw(1))?.refundedAtomic, '1000');
});

void test('a buyer records the charge of a larger deposit after the account is reclaimed', async (t) => {
  const rig = await activityRig(t);
  await rig.serve(1);
  await rig.activity.topUp(7n);
  const settled = await rig.seller.close();
  assert.equal(settled.chargedAtomic, '40');
  rig.vm.expire();
  await rig.vm.send([reclaimInstruction(rig.channelId, rig.terms.feePayer)]);
  const recorded = await rig.withdraw(1);
  assert.equal(recorded?.chargedAtomic, '40');
  assert.equal(recorded.refundedAtomic, '967');
});

void test('a recorded charge stays the same after the account is reclaimed', async (t) => {
  const rig = await activityRig(t);
  const voucher = await rig.serve(1);
  await rig.activity.topUp(7n);
  await rig.activity.payOut(voucher);
  await rig.seller.close();
  assert.equal((await rig.withdraw(1))?.chargedAtomic, '40');
  rig.vm.expire();
  await rig.vm.send([reclaimInstruction(rig.channelId, rig.terms.feePayer)]);
  const observed = await rig.observed();
  assert.equal(observed?.chargedAtomic, '40');
  assert.equal(observed.refundedAtomic, '967');
});

void test('a buyer withdraws while one listed transaction cannot be read', async (t) => {
  const rig = await activityRig(t);
  await rig.serve(1);
  await rig.activity.mention(1);
  const [newest] = rig.vm.history.signatures(rig.channelId);
  assert.ok(newest);
  rig.chain.missingTransaction(newest.signature, true);
  const settled = await rig.withdraw(3);
  assert.equal(settled?.refundedAtomic, '1000');
  assert.equal(await rig.vm.balance(rig.terms.buyer), FUNDS);
});

void test('a seller records its close after SOL reaches the reclaimed address', async (t) => {
  const rig = await activityRig(t);
  await rig.serve(1);
  rig.chain.hideReceipts(true);
  rig.vm.expire();
  await assert.rejects(rig.seller.close());
  assert.equal(await rig.vm.accountInfo(rig.channelId, rig.vm.network), null);
  await rig.vm.send([
    getTransferSolInstruction({
      source: rig.vm.payer,
      destination: address(rig.channelId),
      amount: lamports(1_000_000n),
    }),
  ]);
  rig.chain.hideReceipts(false);
  const settled = await rig.seller.close();
  assert.equal(settled.chargedAtomic, '40');
  assert.equal(rig.seller.snapshot().state, SESSION_STATES.CLOSED);
});
