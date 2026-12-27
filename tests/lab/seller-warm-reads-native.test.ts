import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { SOLANA_TESTNET_CAIP2, type FacilitatorSvmSigner } from '@x402/svm';

import { batchSessionPathsIn, PROTOCOL_FEE } from '@gyblos/config';
import {
  openBatchBuyerBackend,
  openBatchSellerBackend,
} from '@gyblos/payments-upto/batch-session';
import type { PaymentSessionTerms } from '@gyblos/protocol/payment-session';

import { nativeVm } from '../support/paid-native-vm';
import { sessionNativeRpc } from '../support/session-native-rpc';

const WARM_REQUESTS = 2;
const CHARGE = '40';

void test(
  'a warm seller verifies paid requests on an open channel without reading the chain',
  {},
  async (t) => {
    const now = 1800000000000;
    t.mock.method(Date, 'now', () => now);
    t.mock.method(globalThis, 'fetch', async () =>
      assert.fail('External RPC forbidden'),
    );
    const vm = await nativeVm(() => now, SOLANA_TESTNET_CAIP2);
    const local = sessionNativeRpc(vm);
    const root = await mkdtemp(join(tmpdir(), 'gyb-seller-warm-reads-'));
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
    const accountReads = { count: 0 };
    const signer: FacilitatorSvmSigner = {
      ...vm.signer,
      getAccountInfo: async (...args) => {
        accountReads.count += 1;
        return vm.signer.getAccountInfo!(...args);
      },
    };
    const base = {
      rpcUrl: 'http://127.0.0.1:9',
      rpc: local.rpc,
      now: () => now,
    };
    const buyer = await openBatchBuyerBackend({
      ...base,
      paths: batchSessionPathsIn({ GYBLOS_HOME: root }, 'buyer'),
      payer: vm.payer,
    }).create(terms);
    t.after(buyer.dispose);
    const payload = await buyer.open();
    const seller = await openBatchSellerBackend({
      ...base,
      paths: batchSessionPathsIn({ GYBLOS_HOME: root }, 'seller'),
      feePayer: vm.feePayer,
      authorizer: vm.authorizer,
      signer,
    }).create(terms, payload);
    t.after(() => seller.dispose());
    await seller.open(payload);
    let cumulative = 0n;
    const serve = async (index: number) => {
      const request = {
        requestId: index.toString(16).padStart(32, '0'),
        requestDigest: index.toString(16).padStart(64, '0'),
        maxAtomic: '200',
      };
      cumulative += BigInt(CHARGE);
      await buyer.begin(request);
      await seller.reserve(request, terms.buyerNodeId);
      const bill = await seller.finish(request.requestId, CHARGE);
      const voucher = await buyer.approve(bill, CHARGE);
      await seller.accept(bill, voucher, terms.buyerNodeId);
      await buyer.acknowledge(request.requestId);
      return String(cumulative);
    };
    await serve(1);
    accountReads.count = 0;
    local.calls.length = 0;
    for (let index = 2; index <= WARM_REQUESTS + 1; index += 1)
      assert.equal(await serve(index), String(BigInt(CHARGE) * BigInt(index)));
    assert.equal(
      accountReads.count,
      0,
      'warm voucher checks read no account from the chain',
    );
    assert.deepEqual(local.calls, []);
  },
);
