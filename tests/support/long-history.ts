import assert from 'node:assert/strict';

import { AccountRole, address } from '@solana/kit';

import {
  batchSessionObserver,
  recoverBatchBuyer,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { openRig, recoveryOptions } from './recharged-channel';
import { sessionNativeRpc } from './session-native-rpc';
import { OFFLINE_RPC_URL, type Rig } from './unsent-opening';

export const MORE_THAN_ONE_READ = 60;
export const MORE_THAN_ONE_LISTING = 330;

let named = 0;

export async function nameChannel(rig: Rig, channelId: string, times: number) {
  for (let sent = 0; sent < times; sent++) {
    const data = Buffer.from([2, 0, 0, 0, 0]);
    data.writeUInt32LE(200_000 + named++, 1);
    await rig.vm.send([
      {
        programAddress: address('ComputeBudget111111111111111111111111111111'),
        accounts: [{ address: address(channelId), role: AccountRole.READONLY }],
        data,
      },
    ]);
  }
}

export function observerOf(rig: Rig, rpc = sessionNativeRpc(rig.vm).rpc) {
  return batchSessionObserver({
    terms: rig.terms,
    paths: rig.sellerOptions.paths,
    rpcUrl: OFFLINE_RPC_URL,
    rpc,
  });
}

export async function observedRig(
  t: Parameters<typeof openRig>[0],
  depositAtomic?: string,
) {
  const opened = await openRig(t, depositAtomic);
  const { rig } = opened;
  delete rig.sellerOptions.pollMs;
  const useObserver = () => {
    const current = observerOf(rig);
    rig.sellerOptions.observe = current.settlement;
    rig.sellerOptions.chainStatus = current.chainStatus;
  };
  useObserver();
  await rig.restart();
  return { ...opened, useObserver };
}

export async function recovers(
  options: ReturnType<typeof recoveryOptions>,
  attempts: number,
) {
  for (let failed = 1; failed < attempts; failed++)
    await assert.rejects(recoverBatchBuyer(options), {
      code: SESSION_CODES.UNAVAILABLE,
    });
  return recoverBatchBuyer(options);
}

export async function withdraws(
  rig: Rig,
  clock: { now: number },
  flood: () => Promise<void>,
) {
  const options = recoveryOptions(rig, clock);
  assert.equal((await recovers(options, 1))?.settlement, null);
  await flood();
  clock.now += (rig.terms.withdrawDelaySeconds + 10) * 1000;
  rig.vm.time(Math.floor(clock.now / 1000));
  await recoverBatchBuyer(options);
  await recoverBatchBuyer({
    ...options,
    waitForFinal: false,
  });
  return options;
}
