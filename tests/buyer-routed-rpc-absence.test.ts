import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
} from '@gyblos/config/home-payments';
import {
  openBatchBuyerBackend,
  openBatchBuyerPool,
} from '@gyblos/payments-upto/batch-session';
import { OPENING_STATUS } from '@gyblos/protocol/payment-session';

import { batchNativeFinancial } from './support/batch-native';
import { sessionNativeRpc } from './support/session-native-rpc';

const REQUEST_ID = '11'.repeat(16);
const OFFLINE_RPC_URL = 'http://127.0.0.1:9';

async function routedRig(
  t: TestContext,
  lies: (slot: bigint) => Record<string, unknown>,
) {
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
  const state = { lying: false };
  const lied = lies(financial.vm.slot());
  const routed = new Proxy(honest, {
    get: (target, name) =>
      state.lying && typeof name === 'string' && Object.hasOwn(lied, name)
        ? lied[name]
        : Reflect.get(target, name),
  });
  const paths = batchPoolPathsIn({ GYBLOS_HOME: financial.root });
  const pool = await openBatchBuyerPool({
    paths,
    totalDepositAtomic: financial.terms.depositAtomic,
    now: () => now,
    backend: async (channelPaths) =>
      openBatchBuyerBackend({
        paths: channelPaths,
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
  return {
    financial,
    state,
    buyer,
    honest,
    async land(payload: string) {
      await seller.open(payload);
      sellerOpen = false;
      await seller.dispose();
    },
    record: async () =>
      JSON.parse(
        await readFile(
          batchPoolChannelPaths(paths, terms.sellerNodeId).state,
          'utf8',
        ),
      ),
  };
}

void test('a landed deposit is not proven absent by a routed RPC that lies, because the absence proof reads the public RPC', async (t) => {
  const rig = await routedRig(t, (slot) => ({
    getSignaturesForAddress: () => ({ send: async () => [] }),
    getTransaction: () => ({ send: async () => null }),
    getAccountInfo: () => ({
      send: async () => ({ context: { slot }, value: null }),
    }),
    isBlockhashValid: () => ({
      send: async () => ({ context: { slot }, value: false }),
    }),
  }));
  const payload = await rig.buyer.open();
  assert.equal(await rig.buyer.openingRecovery!.claim(), true);
  await rig.land(payload);
  rig.state.lying = true;
  rig.financial.vm.expire();
  assert.equal(
    await rig.buyer.openingRecovery!.status(new AbortController().signal),
    OPENING_STATUS.UNKNOWN,
  );
  await rig.buyer.dispose();
});

void test('the opening hints that bound the absence proof come from the public RPC, not from a routed RPC', async (t) => {
  const fake = '11111111111111111111111111111111';
  const rig = await routedRig(t, () => ({
    getLatestBlockhash: () => ({
      send: async () => ({
        context: { slot: 1n },
        value: { blockhash: fake, lastValidBlockHeight: 0n },
      }),
    }),
    getSlot: () => ({ send: async () => 1n }),
  }));
  rig.state.lying = true;
  await rig.buyer.open().catch(() => undefined);
  rig.state.lying = false;
  const honest = await rig.honest
    .getLatestBlockhash({ commitment: 'finalized' })
    .send();
  const { hints } = await rig.record();
  assert.ok(hints);
  assert.notEqual(hints.blockhash, fake);
  assert.equal(hints.blockhash, honest.value.blockhash);
  assert.notEqual(hints.lastValidBlockHeight, '0');
  await rig.buyer.dispose();
});
