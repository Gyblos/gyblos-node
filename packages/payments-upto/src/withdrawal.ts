import { setTimeout as delay } from 'node:timers/promises';

import {
  createUptoWithdrawal as createWithdrawal,
  parseUptoWithdrawalAttempt,
  type UptoWithdrawRpc as GenericWithdrawRpc,
  type UptoWithdrawalRecovery,
  type UptoWithdrawOptions,
} from 'x402-upto-metered';

import { beforeAbort } from './buyer-observation-rpc';
import { verifyPaymentNetwork, type PaymentGenesisRpc } from './seller-network';

export type UptoWithdrawRpc = GenericWithdrawRpc & PaymentGenesisRpc;

type Deadline = { abortSignal: AbortSignal };

function withdrawalTransport(
  rpc: UptoWithdrawRpc,
  external?: AbortSignal,
): UptoWithdrawRpc {
  const read =
    <Args extends unknown[], Result>(
      method: (...args: Args) => { send(config: Deadline): Promise<Result> },
    ) =>
    (...args: Args) => ({
      send: ({ abortSignal }: Deadline) => {
        const signal = external
          ? AbortSignal.any([external, abortSignal])
          : abortSignal;
        return beforeAbort(signal, () =>
          method(...args).send({ abortSignal: signal }),
        );
      },
    });
  const sendTransaction = rpc.sendTransaction.bind(rpc);
  return {
    getGenesisHash: rpc.getGenesisHash.bind(rpc),
    getAccountInfo: read(rpc.getAccountInfo.bind(rpc)),
    getSlot: read(rpc.getSlot.bind(rpc)),
    getBlockTime: read(rpc.getBlockTime.bind(rpc)),
    getLatestBlockhash: read(rpc.getLatestBlockhash.bind(rpc)),
    sendTransaction: (...args) => ({
      send: ({ abortSignal }) => {
        const signal = external
          ? AbortSignal.any([external, abortSignal])
          : abortSignal;
        signal.throwIfAborted();
        return sendTransaction(...args).send({ abortSignal: signal });
      },
    }),
    getSignatureStatuses: read(rpc.getSignatureStatuses.bind(rpc)),
    ...(rpc.getEpochInfo
      ? { getEpochInfo: read(rpc.getEpochInfo.bind(rpc)) }
      : {}),
  };
}

export function createUptoWithdrawal(
  rpc: UptoWithdrawRpc,
  options: UptoWithdrawOptions,
  signal?: AbortSignal,
) {
  const network = options.network;
  const fixedRpc = withdrawalTransport(rpc, signal);
  const sleep = options.sleep?.bind(options);
  const withdrawal = createWithdrawal(fixedRpc, {
    payer: options.payer,
    network,
    tokenProgram: options.tokenProgram,
    sleep: (ms) => {
      if (!sleep) return delay(ms, undefined, { signal });
      return signal ? beforeAbort(signal, () => sleep(ms)) : sleep(ms);
    },
  });
  return {
    async withdraw(
      input: Parameters<typeof withdrawal.withdraw>[0],
      recovery?: UptoWithdrawalRecovery,
    ) {
      const query = {
        channelId: input.channelId,
        mint: input.mint,
        rentPayer: input.rentPayer,
        maxAtomic: input.maxAtomic,
        splits: input.splits.map((split) => ({
          recipient: split.recipient,
          bps: split.bps,
        })),
      };
      const fixedRecovery = recovery
        ? {
            previous:
              recovery.previous &&
              parseUptoWithdrawalAttempt(recovery.previous),
            save: recovery.save.bind(recovery),
            readOnly: recovery.readOnly,
            ...(recovery.prepare
              ? { prepare: recovery.prepare.bind(recovery) }
              : {}),
            ...(recovery.signed
              ? { signed: recovery.signed.bind(recovery) }
              : {}),
          }
        : undefined;
      await verifyPaymentNetwork(fixedRpc, network, signal);
      signal?.throwIfAborted();
      return withdrawal.withdraw(query, fixedRecovery);
    },
  };
}
