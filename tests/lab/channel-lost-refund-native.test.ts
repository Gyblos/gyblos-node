import assert from 'node:assert/strict';
import { test } from 'node:test';

import { reclaimInstruction, requestCloseInstruction } from 'x402-upto-metered';

import { channelTag } from '@gyblos/desktop/channel-rows';
import { parseDesktopChannels } from '@gyblos/desktop/channels-model';
import { channelListText } from '@gyblos/node-app/buyer-channels-cli';
import { listBuyerChannels } from '@gyblos/node/buyer-channels';
import {
  SESSION_REFUND_TEXT,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { activityRig, GRACE_SECONDS } from '../support/channel-activity';

const LOST = SESSION_REFUND_TEXT.LOST;

type Rig = Awaited<ReturnType<typeof activityRig>>;

async function reclaim(rig: Rig) {
  rig.vm.expire();
  await rig.vm.send([reclaimInstruction(rig.channelId, rig.terms.feePayer)]);
}

async function shown(rig: Rig) {
  const rows = await listBuyerChannels(rig.environment, Date.now());
  const list = parseDesktopChannels({
    channels: rows.map((row) => ({ ...row, withdrawRequested: false })),
    solLamports: null,
  });
  const [row] = list?.channels ?? [];
  assert.ok(row);
  return {
    row,
    app: channelTag(row, row.state, 15).text,
    terminal: channelListText(rows),
  };
}

for (const reclaimed of [false, true])
  void test(`a buyer that closed its USDC account reads that the refund did not return${reclaimed ? ' after the channel account is gone' : ''}`, async (t) => {
    const rig = await activityRig(t);
    await rig.serve(1, '400');
    await rig.activity.closeBuyerAccount();
    await rig.seller.close();
    if (reclaimed) await reclaim(rig);
    const recorded = await rig.withdraw(1);
    assert.equal(recorded?.chargedAtomic, '400');
    assert.equal(recorded.refundedAtomic, null);
    assert.equal(await rig.vm.balance(rig.terms.buyer), 0n);
    const { app, terminal } = await shown(rig);
    assert.equal(app, LOST);
    assert.ok(terminal.endsWith(`  ${LOST}\n`), terminal);
  });

void test('a refund that the buyer took before the distribution is never called lost', async (t) => {
  const rig = await activityRig(t);
  await rig.activity.settle(await rig.serve(1, '400'));
  await rig.vm.send([requestCloseInstruction(rig.vm.payer, rig.channelId)]);
  rig.advance(GRACE_SECONDS + 10);
  await rig.vm.send([rig.activity.seal()]);
  await rig.activity.takeRefund();
  await rig.activity.closeBuyerAccount();
  await rig.vm.send([await rig.activity.distribute()]);
  await reclaim(rig);
  await rig.withdraw(1);
  const { app, terminal } = await shown(rig);
  assert.doesNotMatch(app + terminal, /Not returned/);
});

void test('a refund that the buyer took is never called lost because of tokens that another wallet sent to the channel', async (t) => {
  const rig = await activityRig(t);
  await rig.activity.settle(await rig.serve(1, '400'));
  await rig.vm.send([requestCloseInstruction(rig.vm.payer, rig.channelId)]);
  rig.advance(GRACE_SECONDS + 10);
  await rig.vm.send([rig.activity.seal()]);
  await rig.activity.takeRefund();
  const deposit = BigInt(rig.terms.depositAtomic);
  const donor = await rig.activity.otherWallet(deposit);
  await rig.activity.closeBuyerAccount();
  await rig.vm.send([
    await rig.activity.transfer(donor, rig.channelId, deposit),
  ]);
  await rig.vm.send([await rig.activity.distribute()]);
  const recorded = await rig.withdraw(1);
  assert.equal(recorded?.chargedAtomic, '400');
  assert.equal(recorded.refundLost, undefined);
  const { app, terminal } = await shown(rig);
  assert.doesNotMatch(app + terminal, /Not returned/);
});

void test('a refund paid to another holder of the USDC account is never called lost by a closed account', async (t) => {
  const rig = await activityRig(t);
  await rig.activity.settle(await rig.serve(1, '400'));
  await rig.vm.send([requestCloseInstruction(rig.vm.payer, rig.channelId)]);
  rig.advance(GRACE_SECONDS + 10);
  await rig.activity.withoutBuyerAccount(
    [rig.activity.seal(), await rig.activity.distribute()],
    'handed over',
  );
  await rig.withdraw(1);
  const { app, terminal } = await shown(rig);
  assert.doesNotMatch(app + terminal, /Not returned/);
});

void test('a refund that arrived is still shown as an amount', async (t) => {
  const rig = await activityRig(t);
  await rig.serve(1, '400');
  await rig.seller.close();
  await rig.withdraw(1);
  const { app, terminal } = await shown(rig);
  assert.equal(app, 'Returned 0.0006 USDC');
  assert.ok(terminal.endsWith('  0.0006\n'), terminal);
});

for (const lost of [true, false])
  void test(`a refund that ${lost ? 'was lost' : 'arrived'} is recorded only once its closing transaction can be read`, async (t) => {
    const rig = await activityRig(t);
    await rig.serve(1, '400');
    if (lost) await rig.activity.closeBuyerAccount();
    await rig.seller.close();
    rig.chain.missingTransactions(true);
    assert.equal(await rig.status(), SESSION_STATES.CLOSED);
    assert.equal(await rig.withdraw(1), undefined);
    assert.notEqual((await shown(rig)).row.state, SESSION_STATES.CLOSED);
    rig.chain.missingTransactions(false);
    const recorded = await rig.withdraw(1);
    assert.equal(recorded?.refundedAtomic, lost ? null : '600');
    assert.equal((await shown(rig)).app, lost ? LOST : 'Returned 0.0006 USDC');
  });

const REFUND_READ_SLOTS = 50n;
const OPEN_SLOT_WINDOW = 1500n;

for (const mentions of [0, 40])
  void test(`a refund whose closing transaction stays unreadable is recorded without an amount after a short wait${mentions ? ', also behind other transactions' : ''}`, async (t) => {
    const rig = await activityRig(t);
    await rig.serve(1, '400');
    await rig.activity.closeBuyerAccount();
    await rig.seller.close();
    await rig.activity.mention(mentions);
    rig.chain.missingTransactions(true);
    assert.equal(await rig.withdraw(1), undefined);
    rig.vm.advance(REFUND_READ_SLOTS);
    assert.equal(await rig.withdraw(1), undefined);
    rig.vm.advance(1n);
    const recorded = await rig.withdraw(1);
    assert.equal(recorded?.chargedAtomic, '400');
    assert.equal(recorded.refundedAtomic, null);
    assert.equal(recorded.refundLost, undefined);
  });

void test('a read that fails never proves that the network does not show the refund', async (t) => {
  const rig = await activityRig(t);
  await rig.serve(1, '400');
  await rig.seller.close();
  for (let reads = 0; reads < 3; reads++) {
    rig.chain.failReceipts(true);
    assert.equal(await rig.withdraw(1), undefined);
    rig.vm.advance(REFUND_READ_SLOTS + 1n);
  }
  assert.notEqual((await shown(rig)).row.state, SESSION_STATES.CLOSED);
  rig.chain.failReceipts(false);
  const recorded = await rig.withdraw(1);
  assert.equal(recorded?.refundedAtomic, '600');
  assert.equal((await shown(rig)).app, 'Returned 0.0006 USDC');
});

void test('a refund whose reads keep failing is recorded without an amount after about ten minutes', async (t) => {
  const rig = await activityRig(t);
  await rig.serve(1, '400');
  await rig.seller.close();
  rig.chain.failReceipts(true);
  assert.equal(await rig.withdraw(1), undefined);
  rig.vm.advance(OPEN_SLOT_WINDOW);
  assert.equal(await rig.withdraw(1), undefined);
  rig.vm.advance(1n);
  const recorded = await rig.withdraw(1);
  assert.equal(recorded?.chargedAtomic, '400');
  assert.equal(recorded.refundedAtomic, null);
});

void test('a seller records its close at once although the transaction cannot be read', async (t) => {
  const rig = await activityRig(t);
  await rig.serve(1, '400');
  rig.chain.missingTransactions(true);
  const recorded = await rig.seller.close();
  assert.equal(recorded.chargedAtomic, '400');
  assert.equal(recorded.refundedAtomic, null);
});
