import assert from 'node:assert/strict';
import { test } from 'node:test';

import { requestCloseInstruction } from 'x402-upto-metered';

import {
  SESSION_STATES,
  type SessionVoucher,
} from '@gyblos/protocol/payment-session';

import { channelActivity, GRACE_SECONDS } from '../support/channel-activity';
import { sellerRegistryRig } from '../support/seller-session-registry';
import { chargeQuestion } from '../support/shared-channel';

const PLACES = 16;
const DAY_MS = 86_400_000;
const MENTIONS = 60;
const CHECKS = 5;

void test('a full seller frees every place after its buyers close while it is away', async (t) => {
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const rig = await sellerRegistryRig(PLACES, {
    buyerCount: PLACES + 1,
    now: () => now,
  });
  t.after(rig.dispose);
  const { vm } = rig;
  const waiting = rig.buyers.at(-1)!;
  const rows = rig.buyers.slice(0, PLACES).map((row, index) => ({
    ...row,
    deleted: index % 2 === 0,
    paid: index % 4 < 2,
    dust: BigInt(index % 3),
    activity: channelActivity(vm, row.terms, row.buyer.snapshot().channelId),
  }));
  let registry = await rig.open();
  t.after(() => registry.dispose());
  const vouchers = new Map<string, SessionVoucher>();
  for (const row of rows) {
    const session = await registry
      .backend(row.terms.buyerNodeId)
      .create(row.terms, row.payload);
    await session.open(row.payload);
    const voucher = await chargeQuestion(session, row, '40');
    vouchers.set(voucher.channelId, voucher);
    await session.dispose();
  }
  assert.equal(await registry.permits(waiting.terms.buyerNodeId), false);
  await registry.dispose();
  const close = async (deleted: boolean) => {
    const closing = rows.filter((row) => row.deleted === deleted);
    for (const { activity, buyer, dust, paid, payer } of closing) {
      if (dust > 0n) await activity.donate(dust);
      const { channelId } = buyer.snapshot();
      if (paid) await activity.payOut(vouchers.get(channelId)!);
      await vm.send([requestCloseInstruction(payer, channelId)]);
    }
    now += (GRACE_SECONDS + 10) * 1000;
    vm.time(Math.floor(now / 1000));
    for (const { activity } of closing) {
      await vm.send([activity.seal(), await activity.distribute()]);
      await activity.tokensToEscrow();
    }
  };
  await close(false);
  vm.expire();
  await close(true);
  await rows[0]!.activity.mention(MENTIONS);
  await rows[1]!.activity.mention(MENTIONS);
  now += DAY_MS;
  vm.time(Math.floor(now / 1000));
  registry = await rig.open();
  assert.equal(await registry.permits(waiting.terms.buyerNodeId), false);
  for (const { buyer, deleted, paid, terms } of rows) {
    const { channelId } = buyer.snapshot();
    const account = await vm.accountInfo(channelId, vm.network);
    assert.equal(account === null, deleted);
    const session = await registry.backend(terms.buyerNodeId).create(terms);
    let settled = await session.tick();
    for (let checks = 1; !settled && checks < CHECKS; checks++)
      settled = await session.tick();
    assert.equal(settled?.chargedAtomic, paid ? '40' : '0');
    const buried = terms === rows[1]!.terms;
    const refund = paid ? '960' : '1000';
    assert.equal(settled.refundedAtomic, buried ? null : refund);
    assert.equal(session.snapshot().state, SESSION_STATES.CLOSED);
    await session.dispose();
  }
  assert.equal(await registry.permits(waiting.terms.buyerNodeId), true);
  assert.ok((await registry.list()).every((row) => row.stored?.settled));
});
