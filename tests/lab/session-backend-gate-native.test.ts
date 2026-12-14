import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { SOLANA_TESTNET_CAIP2 } from '@x402/svm';

import { batchSessionPathsIn, PROTOCOL_FEE } from '@gyblos/config';
import {
  inspectBatchSession,
  openBatchBuyerBackend,
  openBatchSellerBackend,
  openingFundsRequirement,
  rpcOpeningFunds,
} from '@gyblos/payments-upto/batch-session';
import {
  PaymentSessionError,
  SESSION_CODES,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { nativeVm } from '../support/paid-native-vm';
import { sessionNativeRpc } from '../support/session-native-rpc';

type NativeRpc = ReturnType<typeof sessionNativeRpc>['rpc'];

function feePayerBalance(
  rpc: NativeRpc,
  feePayer: string,
  balance: () => Promise<bigint>,
): NativeRpc {
  return new Proxy(rpc, {
    get(target, key, receiver) {
      if (key !== 'getBalance') return Reflect.get(target, key, receiver);
      return (owner: string) => {
        assert.equal(owner, feePayer);
        return {
          send: async () => ({
            context: { slot: 0n },
            value: await balance(),
          }),
        };
      };
    },
  });
}

async function openingAt(
  t: TestContext,
  balance: (required: bigint) => () => Promise<bigint>,
) {
  let now = 1800000000000;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const vm = await nativeVm(() => now, SOLANA_TESTNET_CAIP2);
  const local = sessionNativeRpc(vm);
  const root = await mkdtemp(join(tmpdir(), 'gyb-seller-gate-native-'));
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
  const base = { rpcUrl: 'http://127.0.0.1:9', rpc: local.rpc, now: () => now };
  const buyer = await openBatchBuyerBackend({
    ...base,
    paths: batchSessionPathsIn({ GYBLOS_HOME: root }, 'buyer'),
    payer: vm.payer,
  }).create(terms);
  t.after(buyer.dispose);
  const payload = await buyer.open();
  const required = await openingFundsRequirement(rpcOpeningFunds(local.rpc));
  const sellerPaths = batchSessionPathsIn({ GYBLOS_HOME: root }, 'seller');
  const seller = await openBatchSellerBackend({
    ...base,
    rpc: feePayerBalance(local.rpc, vm.feePayer.address, balance(required)),
    paths: sellerPaths,
    feePayer: vm.feePayer,
    authorizer: vm.authorizer,
    signer: vm.signer,
  }).create(terms, payload);
  t.after(() => seller.dispose());
  return { vm, payload, seller, sellerPaths };
}

void test('a seller one lamport short of the opening refuses it before any deposit reaches the chain', async (t) => {
  const f = await openingAt(t, (required) => async () => required - 1n);
  const sends = f.vm.sends();
  await assert.rejects(f.seller.open(f.payload), {
    code: SESSION_CODES.FEE_PAYER_RENT,
  });
  assert.equal(f.vm.sends(), sends);
  assert.equal((await inspectBatchSession(f.sellerPaths))?.released, true);
});

void test('a seller whose fee payer holds exactly the opening requirement opens the channel', async (t) => {
  const f = await openingAt(t, (required) => async () => required);
  const sends = f.vm.sends();
  const opened = await f.seller.open(f.payload);
  assert.ok(opened.channelId);
  assert.ok(f.vm.sends() > sends);
});

void test('a seller whose fee payer balance cannot be read refuses the opening as unavailable, not as a shortfall', async (t) => {
  const f = await openingAt(t, () => async () => {
    throw new Error('rpc down');
  });
  const sends = f.vm.sends();
  await assert.rejects(f.seller.open(f.payload), {
    code: SESSION_CODES.UNAVAILABLE,
  });
  assert.equal(f.vm.sends(), sends);
  assert.equal((await inspectBatchSession(f.sellerPaths))?.released, true);
});

void test('a fee payer that drops below the requirement after the gate is refused by the chain before any deposit lands', async (t) => {
  const f = await openingAt(t, (required) => async () => required);
  f.vm.setLamports(f.vm.feePayer.address, 1_000n);
  const sends = f.vm.sends();
  const error = await f.seller.open(f.payload).then(
    () => assert.fail('the opening must fail'),
    (failure: unknown) => failure,
  );
  assert.ok(error instanceof PaymentSessionError);
  assert.equal(error.code, SESSION_CODES.UNAVAILABLE);
  assert.equal(f.vm.sends(), sends);
});
