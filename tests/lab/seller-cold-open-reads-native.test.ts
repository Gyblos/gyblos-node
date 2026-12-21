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

void test(
  'a seller opens a channel it already verified without verifying it again or rereading the accounts it found',
  {},
  async (t) => {
    const now = 1800000000000;
    t.mock.method(Date, 'now', () => now);
    t.mock.method(globalThis, 'fetch', async () =>
      assert.fail('External RPC forbidden'),
    );
    const vm = await nativeVm(() => now, SOLANA_TESTNET_CAIP2);
    const local = sessionNativeRpc(vm);
    const root = await mkdtemp(join(tmpdir(), 'gyb-seller-cold-open-'));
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
    const reads: { address: string; found: boolean }[] = [];
    const slots = { count: 0 };
    const signer: FacilitatorSvmSigner = {
      ...vm.signer,
      getAccountInfo: async (...args) => {
        const found = await vm.signer.getAccountInfo!(...args);
        reads.push({ address: args[0], found: found !== null });
        return found;
      },
      getSlot: async (...args) => {
        slots.count += 1;
        return vm.signer.getSlot!(...args);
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
    const known = new Set(
      reads.filter((read) => read.found).map((read) => read.address),
    );
    assert.ok(
      known.has(terms.mint),
      'creating the session verified the deposit',
    );
    reads.length = 0;
    slots.count = 0;
    const opened = await seller.open(payload);
    assert.equal(opened.state, 'open');
    assert.deepEqual(
      reads
        .filter((read) => known.has(read.address))
        .map((read) => read.address),
      [],
      'the deposit settle reuses the accounts the first verification found',
    );
    assert.equal(slots.count, 1, 'only the deposit settle checks the slot');
  },
);
