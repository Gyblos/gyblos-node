import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { SOLANA_TESTNET_CAIP2 } from '@x402/svm';
import { signBatchVoucher } from '@x402/svm/batch-settlement/client';

import { batchSessionPathsIn, PROTOCOL_FEE } from '@gyblos/config';
import {
  openBatchBuyerBackend,
  openBatchSellerBackend,
} from '@gyblos/payments-upto/batch-session';
import {
  PAYMENT_SESSION,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { topUpTransaction } from '../support/channel-top-up';
import { nativeVm } from '../support/paid-native-vm';
import { sessionNativeRpc } from '../support/session-native-rpc';

void test('the seller backend confirms a recharge, spends it and returns the rest', async (t) => {
  const now = 1800000000000;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const vm = await nativeVm(() => now, SOLANA_TESTNET_CAIP2);
  const local = sessionNativeRpc(vm);
  const root = await mkdtemp(join(tmpdir(), 'gyb-backend-top-up-'));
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
    depositAtomic: '20000',
    expiresAt: now + 3600000,
    withdrawDelaySeconds: 900,
  };
  const base = {
    rpcUrl: 'http://127.0.0.1:9',
    rpc: local.rpc,
    now: () => now,
  };
  const paths = batchSessionPathsIn({ GYBLOS_HOME: root }, 'seller');
  const buyer = await openBatchBuyerBackend({
    ...base,
    paths: batchSessionPathsIn({ GYBLOS_HOME: root }, 'buyer'),
    payer: vm.payer,
  }).create(terms);
  t.after(buyer.dispose);
  const payload = await buyer.open();
  const seller = await openBatchSellerBackend({
    ...base,
    paths,
    feePayer: vm.feePayer,
    authorizer: vm.authorizer,
    signer: vm.signer,
  }).create(terms, payload);
  t.after(() => seller.dispose());
  const { channelId } = await seller.open(payload);
  const charge = async (id: string, charged: string) => {
    const request = {
      requestId: id.repeat(16),
      requestDigest: id.repeat(32),
      maxAtomic: charged,
    };
    await seller.reserve(request, terms.buyerNodeId);
    const bill = await seller.finish(request.requestId, charged);
    const voucher = await signBatchVoucher(vm.payer, {
      channelId,
      maxClaimableAmount: BigInt(bill.cumulativeAtomic),
      expiresAt: PAYMENT_SESSION.voucherExpiry,
    });
    assert.equal(voucher.expiresAt, PAYMENT_SESSION.voucherExpiry);
    await seller.accept(bill, voucher, terms.buyerNodeId);
  };
  await charge('12', '15000');
  assert.ok(seller.topUp);
  const recharge = {
    channelId,
    depositAtomic: '20000',
    amountAtomic: '30000',
    transaction: await topUpTransaction(
      { vm, terms, sellerOptions: { paths } },
      '30000',
    ),
  };
  assert.equal(await seller.topUp(recharge, terms.buyerNodeId), '50000');
  assert.equal(await vm.balance(terms.buyer), 50000n);
  await charge('34', '25000');
  const settled = await seller.close();
  assert.equal(settled.chargedAtomic, '40000');
  assert.equal(settled.refundedAtomic, '10000');
  assert.equal(await vm.balance(terms.buyer), 60000n);
});
