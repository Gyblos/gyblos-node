import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  batchSessionSpent,
  finalizedKeyCharge,
  inspectBatchSession,
  recoverBatchBuyer,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import {
  MORE_THAN_ONE_READ,
  nameChannel,
  observedRig,
} from './support/long-history';
import { ask, recoveryOptions } from './support/recharged-channel';

const LAST = {
  requestId: '2'.padStart(32, '0'),
  requestDigest: '2'.padStart(64, '0'),
  maxAtomic: '40',
};

for (const collected of [true, false])
  void test(`the last answer that its seller ${collected ? 'collected' : 'did not collect'} is counted exactly when the history of the channel is long`, async (t) => {
    const { rig, clock, channelId } = await observedRig(t);
    const { terms, buyerOptions } = rig;
    await ask(rig, '700');
    await rig.buyer.begin(LAST);
    await rig.seller().reserve(LAST, terms.buyerNodeId);
    const bill = await rig.seller().finish(LAST.requestId, '40');
    const voucher = await rig.buyer.approve(bill, '40');
    if (collected) await rig.seller().accept(bill, voucher, terms.buyerNodeId);
    await nameChannel(rig, channelId, MORE_THAN_ONE_READ);
    const total = collected ? '740' : '700';
    assert.equal((await rig.seller().close())?.chargedAtomic, total);
    await rig.dispose();
    await nameChannel(rig, channelId, MORE_THAN_ONE_READ);
    const before = await inspectBatchSession(buyerOptions.paths);
    assert.equal(before?.snapshot.state, SESSION_STATES.OPEN);
    assert.ok(before.recoverable);
    await recoverBatchBuyer(recoveryOptions(rig, clock));
    const stored = await inspectBatchSession(buyerOptions.paths);
    assert.equal(stored?.snapshot.state, SESSION_STATES.CLOSED);
    assert.equal(stored.settled, true);
    assert.ok(!stored.recoverable);
    assert.ok(!stored.pending);
    assert.equal(batchSessionSpent(stored), total);
    assert.equal(
      await rig.vm.balance(terms.buyer),
      rig.before.buyer - BigInt(total),
    );
    const charge = await finalizedKeyCharge(
      buyerOptions.paths,
      {
        requestId: LAST.requestId,
        executionDigest: LAST.requestDigest,
        maxAtomic: LAST.maxAtomic,
        sellerNodeId: terms.sellerNodeId,
      },
      { payer: terms.buyer, mint: terms.mint, network: terms.network },
      terms.buyerNodeId,
      async () => assert.fail('the journal already holds the settlement'),
    );
    assert.equal(charge, collected ? '40' : '0');
  });
