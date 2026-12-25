import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { signBatchVoucher } from '@x402/svm/batch-settlement/client';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  batchSessionObserver,
  batchSessionSpent,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';
import {
  PAYMENT_SESSION,
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { topUpTransaction } from './support/channel-top-up';
import { ask, openRig } from './support/recharged-channel';
import { sessionNativeRpc } from './support/session-native-rpc';
import { OFFLINE_RPC_URL, type Rig } from './support/unsent-opening';

const DEPOSIT = '30000';
const RECHARGE = '10000';
const FIRST = '25000';
const { maxChannelTopUps, maxRequests } = BATCH_SESSION_DEFAULTS;

const question = (index: number, maxAtomic: string) => ({
  requestId: index.toString(16).padStart(32, '0'),
  requestDigest: index.toString(16).padStart(64, '0'),
  maxAtomic,
});

async function chargedRig(t: TestContext, charged: string) {
  const opened = await openRig(t, DEPOSIT);
  await ask(opened.rig, charged, DEPOSIT);
  return opened;
}

async function sellerJournal({ sellerOptions }: Rig) {
  return JSON.parse(await readFile(sellerOptions.paths.state, 'utf8'));
}

async function recharge(rig: Rig, depositAtomic: string, amount = RECHARGE) {
  rig.vm.expireBlockhash();
  const seller = rig.seller();
  assert.ok(seller.topUp);
  return seller.topUp(
    {
      channelId: rig.buyer.snapshot().channelId,
      depositAtomic,
      amountAtomic: amount,
      transaction: await topUpTransaction(rig, amount),
    },
    rig.terms.buyerNodeId,
  );
}

async function sellerAnswers(rig: Rig, index: number, charged: string) {
  const seller = rig.seller();
  const request = question(index, charged);
  await seller.reserve(request, rig.terms.buyerNodeId);
  const bill = await seller.finish(request.requestId, charged);
  const voucher = await signBatchVoucher(rig.vm.payer, {
    channelId: rig.buyer.snapshot().channelId,
    maxClaimableAmount: BigInt(bill.cumulativeAtomic),
    expiresAt: PAYMENT_SESSION.voucherExpiry,
  });
  assert.equal(voucher.expiresAt, PAYMENT_SESSION.voucherExpiry);
  await seller.accept(bill, voucher, rig.terms.buyerNodeId);
}

async function bothAnswer(rig: Rig, index: number, charged: string) {
  const request = question(index, charged);
  await rig.buyer.begin(request);
  await rig.seller().reserve(request, rig.terms.buyerNodeId);
  const bill = await rig.seller().finish(request.requestId, charged);
  const voucher = await rig.buyer.approve(bill, charged);
  await rig.seller().accept(bill, voucher, rig.terms.buyerNodeId);
  await rig.buyer.acknowledge(request.requestId);
}

void test('a recharged channel that folds its questions still spends up to its confirmed deposit', async (t) => {
  const { rig } = await chargedRig(t, FIRST);
  assert.equal(await recharge(rig, DEPOSIT, '20000'), '50000');
  for (let index = 2; index <= maxRequests + 1; index++)
    await sellerAnswers(rig, index, '100');
  const folded = await sellerJournal(rig);
  assert.ok(folded.folded.count > 0);
  assert.equal(folded.topUps.depositedAtomic, '50000');
  assert.equal(folded.topUps.sent, 1);
  await rig.restart();
  const spent = 25_000 + 100 * maxRequests;
  assert.equal(rig.seller().snapshot().cumulativeAtomic, String(spent));
  assert.ok(spent > Number(DEPOSIT));
  const rest = 50_000 - spent;
  await assert.rejects(
    rig
      .seller()
      .reserve(question(500, String(rest + 1)), rig.terms.buyerNodeId),
    { code: SESSION_CODES.LIMIT },
  );
  await sellerAnswers(rig, 501, String(rest - 1000));
  const closed = await rig.seller().close();
  assert.equal(closed.chargedAtomic, '49000');
  assert.equal(closed.refundedAtomic, '1000');
});

void test('a channel counts the recharges made before it folded its questions', async (t) => {
  const { rig } = await chargedRig(t, FIRST);
  let total = Number(DEPOSIT);
  const again = async (times: number) => {
    for (let index = 0; index < times; index++) {
      const next = await recharge(rig, String(total));
      total += Number(RECHARGE);
      assert.equal(next, String(total));
    }
  };
  await again(3);
  for (let index = 2; index <= maxRequests + 1; index++)
    await sellerAnswers(rig, index, '1');
  const folded = await sellerJournal(rig);
  assert.ok(folded.folded.count > 0);
  assert.equal(folded.topUps.sent, 3);
  await rig.restart();
  const affordable =
    Number(await rig.vm.balance(rig.terms.buyer)) / Number(RECHARGE);
  await again(affordable);
  for (let sent = 3 + affordable; sent < maxChannelTopUps; sent++)
    await assert.rejects(recharge(rig, String(total)), {
      code: SESSION_CODES.UNAVAILABLE,
    });
  assert.equal((await sellerJournal(rig)).topUps.sent, maxChannelTopUps);
  const sent = rig.vm.sends();
  await assert.rejects(recharge(rig, String(total)), {
    code: SESSION_CODES.LIMIT,
  });
  assert.equal(rig.vm.sends(), sent);
});

void test('the owner closes a recharged channel whose questions are folded and gets the whole refund', async (t) => {
  const { rig, channelId } = await openRig(t, DEPOSIT);
  await bothAnswer(rig, 1, '100');
  assert.equal(await recharge(rig, DEPOSIT, '20000'), '50000');
  for (let index = 2; index <= maxRequests + 1; index++)
    await bothAnswer(rig, index, '100');
  const { paths } = rig.buyerOptions;
  const journal = JSON.parse(await readFile(paths.state, 'utf8'));
  assert.ok(journal.folded.count > 0);
  await rig.buyer.closedByOwner?.();
  const spent = 100 * (maxRequests + 1);
  const closed = await rig.seller().close();
  assert.equal(closed.chargedAtomic, String(spent));
  assert.equal(closed.refundedAtomic, String(50_000 - spent));
  const found = await rig.buyer.reconcile((id) =>
    batchSessionObserver({
      terms: rig.terms,
      paths: rig.sellerOptions.paths,
      rpcUrl: OFFLINE_RPC_URL,
      rpc: sessionNativeRpc(rig.vm).rpc,
    }).settlement(id),
  );
  assert.equal(found?.refundedAtomic, closed.refundedAtomic);
  const stored = await inspectBatchSession(paths);
  assert.ok(stored);
  assert.equal(stored.snapshot.channelId, channelId);
  assert.equal(stored.snapshot.state, SESSION_STATES.CLOSED);
  assert.equal(stored.closedByOwner, true);
  assert.equal(batchSessionSpent(stored), String(spent));
  assert.equal(
    await rig.vm.balance(rig.terms.buyer),
    rig.before.buyer - BigInt(spent),
  );
});
