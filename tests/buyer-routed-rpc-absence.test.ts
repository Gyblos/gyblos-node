import assert from 'node:assert/strict';
import { test } from 'node:test';

import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import {
  openBatchBuyerBackend,
  openBatchBuyerPool,
} from '@gyblos/payments-upto/batch-session';
import { OPENING_STATUS } from '@gyblos/protocol/payment-session';

import { batchNativeFinancial } from './support/batch-native';
import { sessionNativeRpc } from './support/session-native-rpc';

const REQUEST_ID = '11'.repeat(16);
const OFFLINE_RPC_URL = 'http://127.0.0.1:9';

void test('a landed deposit is not proven absent by a routed RPC that lies, because the absence proof reads the public RPC', async (t) => {
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const financial = await batchNativeFinancial(() => now, {
    buyerNodeId: '12'.repeat(32),
    sellerNodeId: '34'.repeat(32),
  });
  const seller = financial.seller();
  let sellerOpen = true;
  t.after(() => (sellerOpen ? seller.dispose() : undefined));
  await financial.buyer.dispose();
  const honest = sessionNativeRpc(financial.vm).rpc;
  let lying = false;
  const lies: Record<string, unknown> = {
    getSignaturesForAddress: () => ({ send: async () => [] }),
    getTransaction: () => ({ send: async () => null }),
    getAccountInfo: () => ({
      send: async () => ({
        context: { slot: financial.vm.slot() },
        value: null,
      }),
    }),
    isBlockhashValid: () => ({
      send: async () => ({
        context: { slot: financial.vm.slot() },
        value: false,
      }),
    }),
  };
  const routed = new Proxy(honest, {
    get: (target, name) =>
      lying && typeof name === 'string' && Object.hasOwn(lies, name)
        ? lies[name]
        : Reflect.get(target, name),
  });
  const pool = await openBatchBuyerPool({
    paths: batchPoolPathsIn({ GYBLOS_HOME: financial.root }),
    totalDepositAtomic: financial.terms.depositAtomic,
    now: () => now,
    backend: async (paths) =>
      openBatchBuyerBackend({
        paths,
        rpcUrl: OFFLINE_RPC_URL,
        rpc: routed,
        absenceRpc: honest,
        payer: financial.vm.payer,
        now: () => now,
      }),
  });
  t.after(() => pool.dispose());
  const { terms } = financial;
  await pool.allocate(terms);
  await pool.begin(terms.sellerNodeId, REQUEST_ID);
  const buyer = await (await pool.backend(terms.sellerNodeId)).create(terms);
  const payload = await buyer.open();
  assert.equal(await buyer.openingRecovery!.claim(), true);
  await seller.open(payload);
  sellerOpen = false;
  await seller.dispose();
  lying = true;
  financial.vm.expire();
  assert.equal(
    await buyer.openingRecovery!.status(new AbortController().signal),
    OPENING_STATUS.UNKNOWN,
  );
  await buyer.dispose();
});
