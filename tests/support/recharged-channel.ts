import assert from 'node:assert/strict';
import { type TestContext } from 'node:test';

import { batchSessionPathsIn } from '@gyblos/config/home-payments';
import { recoverBatchBuyer } from '@gyblos/payments-upto/batch-session';

import { batchNativeFinancial } from './batch-native';
import { payOutWhileOpen, topUpChannel } from './channel-top-up';
import { sessionNativeRpc } from './session-native-rpc';
import { OFFLINE_RPC_URL, type Rig } from './unsent-opening';

export const TOP_UP = '800';

export async function openRig(
  t: TestContext,
  depositAtomic?: string,
  funds?: bigint,
) {
  const clock = { now: 1_800_000_000_000 };
  t.mock.method(Date, 'now', () => clock.now);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const rig = await batchNativeFinancial(
    () => clock.now,
    { buyerNodeId: '12'.repeat(32), sellerNodeId: '34'.repeat(32) },
    { depositAtomic, signers: { funds } },
  );
  t.after(() => rig.dispose());
  await rig.seller().open(await rig.buyer.open());
  return { rig, clock, channelId: rig.buyer.snapshot().channelId };
}

export async function rechargedRig(t: TestContext) {
  const opened = await openRig(t);
  await topUpChannel(opened.rig, TOP_UP);
  return opened;
}

export async function ask(
  rig: Rig,
  chargedAtomic: string,
  maxAtomic = '900',
  id = '1',
) {
  const request = {
    requestId: id.padStart(32, '0'),
    requestDigest: id.padStart(64, '0'),
    maxAtomic,
  };
  await rig.buyer.begin(request);
  await rig.seller().reserve(request, rig.terms.buyerNodeId);
  const bill = await rig.seller().finish(request.requestId, chargedAtomic);
  const voucher = await rig.buyer.approve(bill, chargedAtomic);
  await rig.seller().accept(bill, voucher, rig.terms.buyerNodeId);
  await rig.buyer.acknowledge(request.requestId);
}

export function recoveryOptions(rig: Rig, clock: { now: number }) {
  return {
    paths: batchSessionPathsIn({ GYBLOS_HOME: rig.root }, 'buyer'),
    payer: rig.vm.payer,
    rpcUrl: OFFLINE_RPC_URL,
    rpc: sessionNativeRpc(rig.vm).rpc,
    now: () => clock.now,
  };
}

export async function emptiedRig(t: TestContext) {
  const opened = await openRig(t, '10000');
  const { rig } = opened;
  delete rig.sellerOptions.pollMs;
  await rig.restart();
  await ask(rig, '10000', '10000');
  await rig.dispose();
  await payOutWhileOpen(rig);
  return opened;
}

export async function withdrawRecharge(rig: Rig, clock: { now: number }) {
  const options = recoveryOptions(rig, clock);
  assert.equal((await recoverBatchBuyer(options))?.settlement, null);
  clock.now += (rig.terms.withdrawDelaySeconds + 10) * 1000;
  rig.vm.time(Math.floor(clock.now / 1000));
  assert.equal((await recoverBatchBuyer(options))?.settlement, null);
  await recoverBatchBuyer({
    ...options,
    signal: AbortSignal.timeout(3000),
  }).catch(() => undefined);
}
