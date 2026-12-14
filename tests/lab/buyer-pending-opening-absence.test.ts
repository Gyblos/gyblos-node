import assert from 'node:assert/strict';
import { test } from 'node:test';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import { batchSessionPathsIn } from '@gyblos/config/home-payments';
import {
  batchSessionObserver,
  createBatchBuyer,
} from '@gyblos/payments-upto/batch-session';
import { OPENING_STATUS } from '@gyblos/protocol/payment-session';

import { batchNativeFinancial } from '../support/batch-native';
import { sessionNativeRpc } from '../support/session-native-rpc';

type Rig = Awaited<ReturnType<typeof batchNativeFinancial>>;
type Rpc = Parameters<typeof batchSessionObserver>[0]['rpc'];

const OFFLINE_RPC_URL = 'http://127.0.0.1:9';

async function neverLandedOpening(rig: Rig, now: number) {
  await rig.buyer.dispose();
  const vm = rig.vm;
  const buyer = await createBatchBuyer({
    terms: rig.terms,
    paths: batchSessionPathsIn({ GYBLOS_HOME: rig.root }, 'buyer'),
    payer: vm.payer,
    now: () => now,
    hints: async () => ({
      blockhash: vm.hints().recentBlockhash,
      lastValidBlockHeight: vm.hints().lastValidBlockHeight,
      slot: vm.hints().recentSlot,
    }),
    openingStatus: async () => OPENING_STATUS.UNKNOWN,
  });
  try {
    await buyer.open();
    assert.equal(await buyer.openingRecovery!.claim(), true);
  } finally {
    await buyer.dispose();
  }
  rig.vm.expire();
}

function eligibility(rig: Rig, now: number, rpc: Rpc) {
  return paidChannelEligibility(
    { GYBLOS_HOME: rig.root },
    {
      payer: rig.terms.buyer,
      network: rig.terms.network,
      mint: rig.terms.mint,
      nodeId: rig.terms.sellerNodeId,
      owner: rig.terms.owner,
    },
    () => now,
    (paths, terms, channelId, signal) =>
      batchSessionObserver({
        paths,
        terms,
        rpc,
        rpcUrl: OFFLINE_RPC_URL,
      }).status(channelId, signal),
    new AbortController().signal,
  );
}

void test('a sent opening that provably never landed does not block eligibility without a send', async (t) => {
  const now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const rig = await batchNativeFinancial(() => now, {
    buyerNodeId: '12'.repeat(32),
    sellerNodeId: '34'.repeat(32),
  });
  t.after(() => rig.seller().dispose());
  await neverLandedOpening(rig, now);
  const local = sessionNativeRpc(rig.vm);
  const sends = rig.vm.sends();
  const balance = await rig.vm.balance(rig.terms.buyer);

  const result = await eligibility(rig, now, local.rpc);

  assert.equal(result.blocker, null);
  assert.equal(rig.vm.sends(), sends);
  assert.equal(await rig.vm.balance(rig.terms.buyer), balance);
});
