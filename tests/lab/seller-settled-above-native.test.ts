import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { KeyPairSigner } from '@solana/kit';
import { signBatchVoucher } from '@x402/svm/batch-settlement/client';
import { reclaimInstruction, requestCloseInstruction } from 'x402-upto-metered';

import { openBatchSellerRegistry } from '@gyblos/payments-upto/batch-session';
import { limitedFeePayer } from '@gyblos/payments-upto/fee-payer';
import { settlementShares } from '@gyblos/protocol/payment-binding';
import {
  SESSION_CODES,
  SESSION_STATES,
  type SessionVoucher,
} from '@gyblos/protocol/payment-session';

import { activityRig, GRACE_SECONDS } from '../support/channel-activity';
import { settleInstructions } from '../support/channel-payout';
import { sellerRegistryRig } from '../support/seller-session-registry';

const SLOTS = 16;
const SIGNED = '400';
const above = (signed: string) => String(BigInt(signed) + 1n);
const MENTIONS = 40;
const NOW = 1_800_000_000_000;

async function voucherAbove(payer: KeyPairSigner, held: SessionVoucher) {
  const { channelId, expiresAt, maxClaimableAmount } = held;
  const voucher = await signBatchVoucher(payer, {
    channelId,
    maxClaimableAmount: BigInt(above(maxClaimableAmount)),
    expiresAt,
  });
  return { ...held, ...voucher };
}

for (const { name, restarted, closing } of [
  { name: '', restarted: false, closing: false },
  { name: ' after a restart', restarted: true, closing: false },
  { name: ' within the grace period', restarted: false, closing: true },
  {
    name: ' within the grace period after a restart',
    restarted: true,
    closing: true,
  },
])
  void test(`a seller collects and frees every slot settled above its signed total${name}`, async (t) => {
    t.mock.method(Date, 'now', () => NOW);
    t.mock.timers.enable({ apis: ['setInterval'] });
    t.mock.method(globalThis, 'fetch', async () =>
      assert.fail('External RPC forbidden'),
    );
    const rig = await sellerRegistryRig(SLOTS, { buyerCount: SLOTS + 1 });
    t.after(rig.dispose);
    const { vm } = rig;
    const feePayer = limitedFeePayer(vm.feePayer);
    const open = () =>
      openBatchSellerRegistry({
        ...rig.options,
        signer: { ...vm.signer, getSigner: () => feePayer },
      });
    let registry = await open();
    const waiting = rig.buyers[SLOTS]!.terms.buyerNodeId;
    let sellers = [];
    for (const [index, row] of rig.buyers.slice(0, SLOTS).entries()) {
      const { buyer, payer, payload, terms } = row;
      const seller = await registry
        .backend(terms.buyerNodeId)
        .create(terms, payload);
      await seller.open(payload);
      const asked = {
        requestId: index.toString(16).padStart(32, '0'),
        requestDigest: index.toString(16).padStart(64, '0'),
        maxAtomic: SIGNED,
      };
      await buyer.begin(asked);
      await seller.reserve(asked, terms.buyerNodeId);
      const bill = await seller.finish(asked.requestId, SIGNED);
      const held = await buyer.approve(bill, SIGNED);
      await seller.accept(bill, held, terms.buyerNodeId);
      await vm.send(
        settleInstructions(payer.address, await voucherAbove(payer, held)),
      );
      if (closing)
        await vm.send([requestCloseInstruction(payer, held.channelId)]);
      sellers.push({ seller, terms });
    }
    assert.equal(await registry.permits(waiting), false);
    if (restarted) {
      for (const { seller } of sellers) await seller.dispose();
      await registry.dispose();
      registry = await open();
      assert.equal(await registry.permits(waiting), false);
      sellers = await Promise.all(
        sellers.map(async ({ terms }) => ({
          seller: await registry.backend(terms.buyerNodeId).create(terms),
          terms,
        })),
      );
    }
    for (const { seller } of sellers) {
      const settled = await seller.close();
      assert.equal(settled.chargedAtomic, above(SIGNED));
      assert.equal(seller.snapshot().state, SESSION_STATES.CLOSED);
      await seller.dispose();
    }
    const { sellerAtomic } = settlementShares(
      SIGNED,
      rig.buyers[0]!.terms.protocolFeeBps,
    );
    assert.ok(
      (await vm.balance(vm.seller.address)) >=
        BigInt(sellerAtomic) * BigInt(SLOTS),
    );
    assert.equal(await registry.permits(waiting), true);
    await registry.dispose();
  });

for (const paidOut of [false, true])
  void test(`a seller closes a channel settled above its signed total within the grace period${paidOut ? ', after an early payout' : ''}`, async (t) => {
    const rig = await activityRig(t);
    const raised = await voucherAbove(rig.vm.payer, await rig.serve(1, SIGNED));
    if (paidOut) await rig.activity.payOut(raised);
    else await rig.activity.settle(raised);
    await rig.vm.send([requestCloseInstruction(rig.vm.payer, rig.channelId)]);
    const collected = await rig.poll(1);
    assert.equal(collected?.settled.chargedAtomic, above(SIGNED));
    assert.equal(rig.seller.snapshot().state, SESSION_STATES.CLOSED);
  });

void test('a seller that lost the reply to its close finds it without reading the history', async (t) => {
  const rig = await activityRig(t);
  const raised = await voucherAbove(rig.vm.payer, await rig.serve(1, SIGNED));
  await rig.activity.settle(raised);
  await rig.vm.send([requestCloseInstruction(rig.vm.payer, rig.channelId)]);
  rig.vm.loseConfirmation(true);
  assert.equal(await rig.poll(1), undefined);
  rig.vm.loseConfirmation(false);
  await rig.activity.mention(MENTIONS);
  assert.equal((await rig.poll(1))?.settled.chargedAtomic, above(SIGNED));
  assert.equal(rig.seller.snapshot().state, SESSION_STATES.CLOSED);
});

for (const { name, signed, topUp } of [
  { name: 'above its signed total', signed: SIGNED, topUp: 0n },
  { name: 'above the agreed deposit', signed: '1000', topUp: 7n },
])
  for (const reclaimed of topUp ? [false] : [false, true])
    void test(`a seller that was away records a channel settled ${name}${reclaimed ? ' and reclaimed' : ''}`, async (t) => {
      const rig = await activityRig(t);
      const held = await rig.serve(1, signed);
      if (topUp) await rig.activity.topUp(topUp);
      await rig.activity.payOut(await voucherAbove(rig.vm.payer, held));
      await rig.vm.send([requestCloseInstruction(rig.vm.payer, rig.channelId)]);
      rig.advance(GRACE_SECONDS + 10);
      await rig.vm.send([rig.activity.seal(), await rig.activity.distribute()]);
      if (reclaimed) {
        rig.vm.expire();
        await rig.vm.send([
          reclaimInstruction(rig.channelId, rig.terms.feePayer),
        ]);
      }
      const collected = await rig.seller.close();
      assert.equal(collected.chargedAtomic, above(signed));
      assert.equal(rig.seller.snapshot().state, SESSION_STATES.CLOSED);
    });

void test('a seller that saw the settled amount records it when the buyer finishes the close and the account is gone', async (t) => {
  const rig = await activityRig(t);
  const held = await rig.serve(1, SIGNED);
  await rig.activity.topUp(7n);
  await rig.activity.payOut(await voucherAbove(rig.vm.payer, held));
  await rig.vm.send([requestCloseInstruction(rig.vm.payer, rig.channelId)]);
  const refused = t.mock.method(rig.vm.signer, 'simulateTransaction', () =>
    Promise.reject(new Error('Synthetic simulation unavailable')),
  );
  assert.equal(await rig.poll(1), undefined);
  refused.mock.restore();
  rig.advance(GRACE_SECONDS + 10);
  await rig.vm.send([rig.activity.seal(), await rig.activity.distribute()]);
  rig.vm.expire();
  await rig.vm.send([reclaimInstruction(rig.channelId, rig.terms.feePayer)]);
  assert.equal((await rig.poll(1))?.settled.chargedAtomic, above(SIGNED));
  assert.equal(rig.seller.snapshot().state, SESSION_STATES.CLOSED);
});

for (const read of [SIGNED, '1000'])
  void test(`a seller that once reads ${read} as settled by mistake still collects its signed total`, async (t) => {
    const rig = await activityRig(t);
    await rig.serve(1, SIGNED);
    await rig.chain.snapshotAccount(rig.channelId);
    rig.chain.patchAccountData(rig.channelId, (data) => {
      const deposit = Buffer.alloc(8);
      deposit.writeBigUInt64LE(BigInt(rig.terms.depositAtomic));
      const at = data.indexOf(deposit);
      assert.notEqual(at, -1);
      data.writeBigUInt64LE(BigInt(read), at + deposit.length);
    });
    rig.chain.freezeAccount(rig.channelId);
    await assert.rejects(rig.seller.close(), {
      code: SESSION_CODES.UNVERIFIED,
    });
    rig.chain.unfreezeAccount(rig.channelId);
    const collected = await rig.seller.close();
    assert.equal(collected.chargedAtomic, SIGNED);
    const { sellerAtomic } = settlementShares(SIGNED, rig.terms.protocolFeeBps);
    assert.equal(await rig.vm.balance(rig.terms.payTo), BigInt(sellerAtomic));
  });
