import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { signBatchVoucher } from '@x402/svm/batch-settlement/client';

import { inspectBatchSession } from '@gyblos/payments-upto/batch-session';
import {
  PAYMENT_SESSION,
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';
import type { SessionTopUp } from '@gyblos/protocol/session-top-up';

import { batchDeferred } from './support/batch-deferred';
import { topUpChannel, topUpTransaction } from './support/channel-top-up';
import { ask, openRig } from './support/recharged-channel';
import type { Rig } from './support/unsent-opening';

const DEPOSIT = '30000';
const AMOUNT = '20000';
const TOTAL = '50000';
const CHARGED = '25000';

async function chargedRig(t: TestContext) {
  const opened = await openRig(t, DEPOSIT);
  await ask(opened.rig, CHARGED, DEPOSIT);
  return opened;
}

async function topUpRequest(rig: Rig, amount = AMOUNT): Promise<SessionTopUp> {
  return {
    channelId: rig.buyer.snapshot().channelId,
    depositAtomic: DEPOSIT,
    amountAtomic: amount,
    transaction: await topUpTransaction(rig, amount),
  };
}

function send(rig: Rig, request: SessionTopUp, peer = rig.terms.buyerNodeId) {
  const seller = rig.seller();
  assert.ok(seller.topUp);
  return seller.topUp(request, peer);
}

function question(id: string, maxAtomic: string) {
  return {
    requestId: id.padStart(32, '0'),
    requestDigest: id.padStart(64, '0'),
    maxAtomic,
  };
}

async function answer(rig: Rig, id: string, charged: string) {
  const seller = rig.seller();
  const bill = await seller.finish(id.padStart(32, '0'), charged);
  const { channelId } = rig.buyer.snapshot();
  const voucher = await signBatchVoucher(rig.vm.payer, {
    channelId,
    maxClaimableAmount: BigInt(bill.cumulativeAtomic),
    expiresAt: PAYMENT_SESSION.voucherExpiry,
  });
  assert.equal(voucher.expiresAt, PAYMENT_SESSION.voucherExpiry);
  await seller.accept(bill, voucher, rig.terms.buyerNodeId);
}

const transactions = (rig: Rig, channelId: string) =>
  rig.vm.history.signatures(channelId, undefined, 100).length;

void test('a recharged channel takes a question its first deposit could not hold', async (t) => {
  const { rig } = await chargedRig(t);
  await assert.rejects(
    rig.seller().reserve(question('2', '20000'), rig.terms.buyerNodeId),
    { code: SESSION_CODES.LIMIT },
  );
  assert.equal(await send(rig, await topUpRequest(rig)), TOTAL);
  await rig.seller().reserve(question('2', '20000'), rig.terms.buyerNodeId);
  await answer(rig, '2', '20000');
  const closed = await rig.seller().close();
  assert.equal(closed.chargedAtomic, '45000');
  assert.equal(closed.refundedAtomic, '5000');
});

void test('repeating a recharge gives the same total and sends nothing more', async (t) => {
  const { rig, channelId } = await chargedRig(t);
  const request = await topUpRequest(rig);
  assert.equal(await send(rig, request), TOTAL);
  const sent = transactions(rig, channelId);
  assert.equal(await send(rig, request), TOTAL);
  await rig.restart();
  assert.equal(await send(rig, request), TOTAL);
  assert.equal(transactions(rig, channelId), sent);
  await rig.seller().reserve(question('2', '20000'), rig.terms.buyerNodeId);
});

void test('a recharge finishes while an answer is still running', async (t) => {
  const { rig } = await chargedRig(t);
  await rig.seller().reserve(question('2', '5000'), rig.terms.buyerNodeId);
  assert.equal(await send(rig, await topUpRequest(rig)), TOTAL);
  await answer(rig, '2', '5000');
  assert.equal(rig.seller().snapshot().cumulativeAtomic, DEPOSIT);
});

void test('an answer runs from start to end while a recharge waits for the chain', async (t) => {
  const { rig } = await chargedRig(t);
  const arrived = batchDeferred<void>();
  const settled = batchDeferred<void>();
  const read = rig.sellerOptions.chainDeposit;
  assert.ok(read);
  rig.sellerOptions.chainDeposit = async (id) => {
    arrived.resolve();
    await settled.promise;
    return read(id);
  };
  await rig.restart();
  const recharge = send(rig, await topUpRequest(rig));
  await arrived.promise;
  await rig.seller().reserve(question('2', '5000'), rig.terms.buyerNodeId);
  await answer(rig, '2', '5000');
  await rig.seller().tick();
  assert.equal(
    rig.seller().snapshot().state,
    SESSION_STATES.OPEN,
    'a spent channel is not closed while its recharge is running',
  );
  await assert.rejects(send(rig, await topUpRequest(rig, '10000')), {
    code: SESSION_CODES.BUSY,
  });
  settled.resolve();
  assert.equal(await recharge, TOTAL);
});

void test('a recharge whose reply was lost is recorded without sending it again', async (t) => {
  const { rig, channelId } = await chargedRig(t);
  const request = await topUpRequest(rig);
  await topUpChannel(rig, AMOUNT);
  const sent = transactions(rig, channelId);
  assert.equal(await send(rig, request), TOTAL);
  assert.equal(transactions(rig, channelId), sent);
});

void test('a recharge counts only when the finalized deposit shows it', async (t) => {
  const { rig, channelId } = await chargedRig(t);
  const read = rig.sellerOptions.chainDeposit;
  assert.ok(read);
  rig.sellerOptions.chainDeposit = async () => DEPOSIT;
  rig.sellerOptions.openingConfirmMs = 50;
  await rig.restart();
  const request = await topUpRequest(rig);
  await assert.rejects(send(rig, request), { code: SESSION_CODES.UNAVAILABLE });
  await assert.rejects(
    rig.seller().reserve(question('2', '20000'), rig.terms.buyerNodeId),
    { code: SESSION_CODES.LIMIT },
  );
  const sent = transactions(rig, channelId);
  rig.sellerOptions.chainDeposit = read;
  await rig.restart();
  assert.equal(await send(rig, request), TOTAL);
  assert.equal(transactions(rig, channelId), sent);
});

void test('a deposit that is neither the old nor the new total is refused', async (t) => {
  const { rig, channelId } = await chargedRig(t);
  const request = await topUpRequest(rig);
  await topUpChannel(rig, '10000');
  const sent = transactions(rig, channelId);
  await assert.rejects(send(rig, request), { code: SESSION_CODES.UNVERIFIED });
  assert.equal(transactions(rig, channelId), sent);
});

void test('a recharge outside its limits or of another channel sends nothing', async (t) => {
  const { rig, channelId } = await chargedRig(t);
  const request = await topUpRequest(rig);
  const sent = transactions(rig, channelId);
  for (const [change, code] of [
    [{ amountAtomic: '9999' }, SESSION_CODES.LIMIT],
    [{ amountAtomic: '995001' }, SESSION_CODES.LIMIT],
    [{ amountAtomic: '4970001' }, SESSION_CODES.LIMIT],
    [{ depositAtomic: '40000' }, SESSION_CODES.BINDING],
    [{ channelId: rig.terms.buyer }, SESSION_CODES.BINDING],
    [{ amountAtomic: '30000' }, SESSION_CODES.UNAVAILABLE],
    [{ transaction: 'AAAA' }, SESSION_CODES.UNVERIFIED],
  ] as const)
    await assert.rejects(send(rig, { ...request, ...change }), { code });
  await assert.rejects(send(rig, request, rig.terms.sellerNodeId), {
    code: SESSION_CODES.BINDING,
  });
  assert.equal(transactions(rig, channelId), sent);
  assert.equal(await send(rig, request), TOTAL);
});

void test('a closed channel takes no recharge', async (t) => {
  const { rig } = await chargedRig(t);
  const request = await topUpRequest(rig);
  await rig.seller().close();
  await assert.rejects(send(rig, request), { code: SESSION_CODES.CLOSED });
});

void test('a journal keeps one recharge total and no transaction', async (t) => {
  const { rig } = await chargedRig(t);
  const request = await topUpRequest(rig);
  await send(rig, request);
  const { paths } = rig.sellerOptions;
  const text = await readFile(paths.state, 'utf8');
  assert.equal(JSON.parse(text).topUps.depositedAtomic, TOTAL);
  assert.equal(rig.seller().depositAtomic?.(), TOTAL);
  assert.ok(!text.includes(request.transaction));
  assert.ok(await inspectBatchSession(paths));
});
