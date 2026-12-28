import assert from 'node:assert/strict';
import { test } from 'node:test';

import { signBatchVoucher } from '@x402/svm/batch-settlement/client';
import { requestCloseInstruction } from 'x402-upto-metered';

import { openBatchSellerRegistry } from '@gyblos/payments-upto/batch-session';
import { limitedFeePayer } from '@gyblos/payments-upto/fee-payer';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { channelActivity, GRACE_SECONDS } from '../support/channel-activity';
import { sellerRegistryRig } from '../support/seller-session-registry';
import { chargeQuestion } from '../support/shared-channel';

const PLACES = 16;
const DEPOSIT = 1000n;
const ENDINGS = ['settled above', 'sealed', 'refund taken', 'left'] as const;
const CHECKS = 5;

void test('a full seller frees every place however its buyers ended their channels while it was away', async (t) => {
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
  const feePayer = limitedFeePayer(vm.feePayer);
  const open = () =>
    openBatchSellerRegistry({
      ...rig.options,
      signer: { ...vm.signer, getSigner: () => feePayer },
    });
  const waiting = rig.buyers.at(-1)!.terms.buyerNodeId;
  const rows = rig.buyers.slice(0, PLACES).map((row, index) => ({
    ...row,
    ending: ENDINGS[index % ENDINGS.length]!,
    used: index % 8 < 4,
    activity: channelActivity(vm, row.terms, row.buyer.snapshot().channelId),
  }));
  let registry = await open();
  t.after(() => registry.dispose());
  for (const row of rows) {
    const { ending, payer, payload, terms, used } = row;
    const session = await registry
      .backend(terms.buyerNodeId)
      .create(terms, payload);
    await session.open(payload);
    if (used) await chargeQuestion(session, row, '40');
    if (ending === 'settled above') {
      const { channelId } = row.buyer.snapshot();
      const above = { channelId, maxClaimableAmount: 41n, expiresAt: 0 };
      await row.activity.settle({
        ...above,
        ...(await signBatchVoucher(payer, above)),
        maxClaimableAmount: '41',
      });
    }
    await session.dispose();
  }
  await registry.dispose();
  vm.expire();
  for (const { buyer, ending, payer } of rows)
    if (ending !== 'settled above')
      await vm.send([
        requestCloseInstruction(payer, buyer.snapshot().channelId),
      ]);
  now += (GRACE_SECONDS + 10) * 1000;
  vm.time(Math.floor(now / 1000));
  for (const { activity, ending, payer } of rows) {
    if (ending === 'sealed' || ending === 'refund taken')
      await vm.send([activity.seal()]);
    if (ending === 'refund taken') await activity.takeRefund(payer);
  }
  registry = await open();
  assert.equal(await registry.permits(waiting), false);
  for (const { ending, terms } of rows) {
    const session = await registry.backend(terms.buyerNodeId).create(terms);
    let settled =
      ending === 'settled above' ? await session.close() : undefined;
    for (let check = 0; !settled && check < CHECKS; check++)
      settled = await session.tick().catch(() => undefined);
    const charged = ending === 'settled above' ? 41n : 0n;
    assert.equal(settled?.chargedAtomic, String(charged));
    assert.equal(
      settled.refundedAtomic,
      ending === 'refund taken' ? null : String(DEPOSIT - charged),
    );
    assert.equal(session.snapshot().state, SESSION_STATES.CLOSED);
    await session.dispose();
  }
  assert.equal(await registry.permits(waiting), true);
  assert.ok((await registry.list()).every((row) => row.stored?.settled));
});
