// Startup financial backends and independent observers over the pinned SDK/native program in LiteSVM.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { address } from '@solana/kit';
import { SOLANA_TESTNET_CAIP2 } from '@x402/svm';
import { UPTO_ERROR_CODES } from 'x402-upto-metered';

import { batchSessionPathsIn, PROTOCOL_FEE } from '@gyblos/config';
import {
  batchSessionObserver,
  inspectBatchSession,
  openBatchBuyerBackend,
  openBatchSellerBackend,
  BATCH_CHANNEL_STATUS as STATUS,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { CHANNEL_OPEN } from '../support/channel-status';
import { nativeVm } from '../support/paid-native-vm';
import { sessionNativeRpc } from '../support/session-native-rpc';

void test(
  'startup backends prove original native opening, cumulative usage and actual finalized refund independently',
  {},
  async (t) => {
    const now = 1800000000000;
    t.mock.method(Date, 'now', () => now);
    t.mock.method(globalThis, 'fetch', async () =>
      assert.fail('External RPC forbidden'),
    );
    const vm = await nativeVm(() => now, SOLANA_TESTNET_CAIP2);
    const local = sessionNativeRpc(vm);
    const root = await mkdtemp(join(tmpdir(), 'gyb-session-backend-native-'));
    const terms: PaymentSessionTerms = {
      buyer: vm.payer.address,
      buyerNodeId: '12'.repeat(32),
      owner: vm.seller.address,
      sellerNodeId: '34'.repeat(32),
      network: vm.network,
      mint: vm.mint.address,
      payTo: vm.seller.address,
      feePayer: vm.feePayer.address,
      authorizer: vm.authorizer.address,
      treasury: vm.fee.address,
      protocolFeeBps: PROTOCOL_FEE.bps,
      depositAtomic: '1000',
      expiresAt: now + 3600000,
      withdrawDelaySeconds: 900,
    };
    const buyerPaths = batchSessionPathsIn({ GYBLOS_HOME: root }, 'buyer');
    const sellerPaths = batchSessionPathsIn({ GYBLOS_HOME: root }, 'seller');
    const base = {
      rpcUrl: 'http://127.0.0.1:9',
      rpc: local.rpc,
      now: () => now,
    };
    const buyerBackend = openBatchBuyerBackend({
      ...base,
      paths: buyerPaths,
      payer: vm.payer,
    });
    const buyer = await buyerBackend.create(terms);
    t.after(buyer.dispose);
    const payload = await buyer.open();
    const signal = new AbortController().signal;
    assert.equal(await buyer.openingRecovery!.status(signal), 'unknown');
    const sellerBackend = openBatchSellerBackend({
      ...base,
      paths: sellerPaths,
      feePayer: vm.feePayer,
      authorizer: vm.authorizer,
      signer: vm.signer,
      // A lost confirmation reaches restart recovery instead of the bounded confirmation wait.
      openingConfirmMs: 0,
    });
    const invalid = JSON.parse(payload);
    invalid.voucher.signature = Buffer.alloc(64).toString('base64');
    await assert.rejects(sellerBackend.create(terms, JSON.stringify(invalid)));
    invalid.voucher.signature = '1'.repeat(64);
    await assert.rejects(sellerBackend.create(terms, JSON.stringify(invalid)), {
      code: SESSION_CODES.UNVERIFIED,
      cause: new Error('invalid_batch_settlement_svm_voucher_signature'),
    });
    assert.equal(await inspectBatchSession(sellerPaths), undefined);
    await assert.rejects(sellerBackend.create(terms, ' '.repeat(8193)), {
      code: SESSION_CODES.LIMIT,
    });
    assert.equal(await inspectBatchSession(sellerPaths), undefined);
    let seller = await sellerBackend.create(terms, payload);
    t.after(() => seller.dispose());
    const before = vm.sends();
    vm.loseConfirmation(true);
    await assert.rejects(seller.open(payload));
    vm.loseConfirmation(false);
    const submitted = vm.sends();
    assert.equal(await buyer.openingRecovery!.status(signal), 'present');
    assert.equal(await buyer.open(), payload);
    assert.ok(submitted > before);
    assert.equal(
      await vm.balance(terms.buyer),
      99000n,
      'only one funded deposit landed',
    );
    await seller.dispose();
    seller = await sellerBackend.create(terms);
    const opened = await seller.open(payload);
    assert.equal(vm.sends(), submitted, 'restore never submits a new deposit');
    const observer = batchSessionObserver({
      ...base,
      terms,
      paths: sellerPaths,
    });
    assert.equal(await observer.opening(JSON.parse(payload)), true);
    local.calls.length = 0;
    for (let check = 0; check < 2; check++) {
      assert.equal(
        await observer.status(opened.channelId, signal),
        SESSION_STATES.OPEN,
      );
      assert.equal(local.calls.includes('getSignaturesForAddress'), false);
      assert.equal(local.calls.includes('getTransaction'), false);
      assert.equal(local.calls.includes('getAccountInfo'), true);
      local.calls.length = 0;
    }
    const seen = await observer.chainStatus(opened.channelId);
    const deposit = BigInt(terms.depositAtomic);
    const account = { status: CHANNEL_OPEN, deposit, slot: vm.slot() };
    assert.deepEqual(seen, { ...account, height: vm.height() });
    local.incomplete(true);
    assert.deepEqual(await observer.chainStatus(opened.channelId), seen);
    assert.equal(await observer.opening(JSON.parse(payload), signal), true);
    const mismatched = JSON.parse(payload);
    mismatched.voucher.signature = '0'.repeat(64);
    await assert.rejects(observer.opening(mismatched, signal), {
      code: SESSION_CODES.BINDING,
    });
    local.incomplete(false);
    const fresh = batchSessionObserver({ ...base, terms, paths: sellerPaths });
    local.calls.length = 0;
    assert.equal(
      await fresh.status(opened.channelId, signal),
      SESSION_STATES.OPEN,
    );
    assert.equal(local.calls.includes('getSignaturesForAddress'), true);
    local.calls.length = 0;
    assert.equal(
      await fresh.status(opened.channelId, signal),
      SESSION_STATES.OPEN,
    );
    assert.equal(local.calls.includes('getSignaturesForAddress'), false);
    assert.equal(local.calls.includes('getAccountInfo'), true);
    const warm = batchSessionObserver({
      ...base,
      terms,
      paths: sellerPaths,
    });
    assert.equal(
      await warm.status(opened.channelId, signal),
      SESSION_STATES.OPEN,
    );
    const sealed = batchSessionObserver({
      ...base,
      terms,
      paths: sellerPaths,
    });
    assert.equal(await sealed.opening(JSON.parse(payload)), true);
    const request = {
      requestId: '12'.repeat(16),
      requestDigest: '34'.repeat(32),
      maxAtomic: '200',
    };
    await buyer.begin(request);
    await seller.reserve(request, terms.buyerNodeId);
    const bill = await seller.finish(request.requestId, '40');
    const voucher = await buyer.approve(bill, '40');
    await seller.accept(bill, voucher, terms.buyerNodeId);
    await buyer.acknowledge(request.requestId);
    assert.equal(vm.sends(), submitted);
    await local.snapshotAccount(opened.channelId);
    const beforeClose = await vm.accountInfo(
      address(opened.channelId),
      vm.network,
    );
    const openJournal = await readFile(sellerPaths.state);
    const settled = await seller.close();
    assert.equal(settled.chargedAtomic, '40');
    assert.equal(settled.refundedAtomic, '960');
    assert.deepEqual(await buyer.reconcile(buyerBackend.observe), settled);
    assert.equal(
      await observer.status(opened.channelId, signal),
      SESSION_STATES.CLOSED,
    );
    local.hideOriginal(true);
    await assert.rejects(sealed.status(opened.channelId, signal), {
      code: SESSION_CODES.UNVERIFIED,
    });
    local.hideOriginal(false);
    const afterClose = await vm.accountInfo(
      address(opened.channelId),
      vm.network,
    );
    assert.ok(beforeClose);
    assert.ok(afterClose);
    const beforeBytes = Buffer.from(beforeClose.data[0], 'base64');
    const afterBytes = Buffer.from(afterClose.data[0], 'base64');
    const changedWatermarks: number[] = [];
    for (let index = 0; index + 8 <= beforeBytes.length; index++)
      if (
        beforeBytes.readBigUInt64LE(index) === 0n &&
        afterBytes.readBigUInt64LE(index) === 40n
      )
        changedWatermarks.push(index);
    assert.equal(changedWatermarks.length, 1);
    const watermark = changedWatermarks[0]!;
    local.patchAccountData(opened.channelId, (data) => {
      data.writeBigUInt64LE(40n, watermark);
    });
    local.freezeAccount(opened.channelId);
    const racing = batchSessionObserver({
      ...base,
      terms,
      paths: sellerPaths,
    });
    assert.equal(
      await racing.status(opened.channelId, signal),
      SESSION_STATES.CLOSED,
    );
    assert.equal(
      await racing.status(opened.channelId, signal),
      SESSION_STATES.CLOSED,
    );
    local.calls.length = 0;
    assert.equal(
      await warm.status(opened.channelId, signal),
      SESSION_STATES.CLOSED,
    );
    assert.equal(local.calls.includes('getSignaturesForAddress'), true);
    local.hideReceipts(true);
    const unproven = batchSessionObserver({
      ...base,
      terms,
      paths: sellerPaths,
    });
    const hidden = batchSessionObserver({
      ...base,
      terms,
      paths: sellerPaths,
    });
    assert.equal(await hidden.opening(JSON.parse(payload)), true);
    for (const unsettled of [unproven, unproven, hidden, hidden])
      await assert.rejects(unsettled.status(opened.channelId, signal), {
        code: UPTO_ERROR_CODES.UNAVAILABLE,
      });
    local.hideReceipts(false);
    local.wrongFee(true);
    const uncertain = batchSessionObserver({
      ...base,
      terms,
      paths: sellerPaths,
    });
    const advanced = async (observer: typeof uncertain) =>
      assert.equal(
        await observer.status(opened.channelId, signal),
        STATUS.ADVANCED,
      );
    await advanced(uncertain);
    await advanced(uncertain);
    local.patchAccountData(opened.channelId, (data) => {
      data.writeBigUInt64LE(0n, watermark);
    });
    await advanced(uncertain);
    local.wrongFee(false);
    assert.equal(
      await uncertain.status(opened.channelId, signal),
      SESSION_STATES.CLOSED,
    );
    let releaseAccount!: () => void;
    let enteredAccount!: () => void;
    const entered = new Promise<void>((resolve) => {
      enteredAccount = resolve;
    });
    local.beforeAccountRead(
      () =>
        new Promise<void>((resolve) => {
          enteredAccount();
          releaseAccount = resolve;
        }),
    );
    const slowStatus = fresh.status(opened.channelId, signal);
    await Promise.race([
      entered,
      slowStatus.then(
        () => assert.fail('status completed before the account read hook'),
        (error) => assert.fail(error),
      ),
    ]);
    local.beforeAccountRead(async () => {});
    assert.ok(await fresh.settlement(opened.channelId));
    releaseAccount();
    assert.equal(await slowStatus, SESSION_STATES.CLOSED);
    assert.equal(
      await sealed.status(opened.channelId, signal),
      SESSION_STATES.CLOSED,
    );
    const doubtful = batchSessionObserver({
      ...base,
      terms,
      paths: sellerPaths,
    });
    assert.equal(await doubtful.opening(JSON.parse(payload)), true);
    local.wrongFee(true);
    await assert.rejects(doubtful.settlement(opened.channelId), {
      code: SESSION_CODES.UNVERIFIED,
    });
    await advanced(doubtful);
    local.wrongFee(false);
    const cold = batchSessionObserver({
      ...base,
      terms,
      paths: sellerPaths,
    });
    assert.equal(
      await cold.status(opened.channelId, signal),
      SESSION_STATES.CLOSED,
    );
    const concurrent = batchSessionObserver({
      ...base,
      terms,
      paths: sellerPaths,
    });
    let releaseReceipt!: () => void;
    let enteredReceipt!: () => void;
    const receiptEntered = new Promise<void>((resolve) => {
      enteredReceipt = resolve;
    });
    local.beforeReceiptRead(
      () =>
        new Promise<void>((resolve) => {
          enteredReceipt();
          releaseReceipt = resolve;
        }),
    );
    const scanning = concurrent.status(opened.channelId, signal);
    await Promise.race([
      receiptEntered,
      scanning.then(
        () => assert.fail('status completed before the receipt read hook'),
        (error) => assert.fail(error),
      ),
    ]);
    local.beforeReceiptRead(async () => {});
    assert.equal(
      await concurrent.status(opened.channelId, signal),
      SESSION_STATES.CLOSED,
    );
    releaseReceipt();
    assert.equal(await scanning, SESSION_STATES.CLOSED);
    const interrupted = batchSessionObserver({
      ...base,
      terms,
      paths: sellerPaths,
    });
    local.failReceipts(true);
    await assert.rejects(interrupted.status(opened.channelId, signal), {
      code: UPTO_ERROR_CODES.UNAVAILABLE,
    });
    local.failReceipts(false);
    assert.equal(
      await interrupted.status(opened.channelId, signal),
      SESSION_STATES.CLOSED,
    );
    local.hideOriginal(true);
    assert.equal(await observer.settlement(opened.channelId), undefined);
    local.hideOriginal(false);
    local.wrongFee(true);
    await assert.rejects(observer.settlement(opened.channelId), {
      code: SESSION_CODES.UNVERIFIED,
    });
    local.wrongFee(false);
    local.incomplete(true);
    assert.equal(await observer.settlement(opened.channelId), undefined);
    local.incomplete(false);
    await writeFile(sellerPaths.state, openJournal);
    const reused = await observer.reused(opened.channelId);
    assert.equal(reused, SESSION_STATES.CLOSED);
    local.wrongGenesis(true);
    await assert.rejects(observer.settlement(opened.channelId));
  },
);
