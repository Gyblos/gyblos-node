// Passes a single observation deadline to each Solana SDK read; never sends a transaction.
import { createSolanaRpc } from '@solana/kit';
import type { UptoSignaturesRpc, UptoTransactionRpc } from 'x402-upto-metered';

import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';

import type { PaymentGenesisRpc } from './seller-network';

function retainedSlot(value: bigint) {
  if (typeof value !== 'bigint' || value < 0n)
    return sessionFail(SESSION_CODES.UNVERIFIED);
  return value;
}

export function observationSdk(
  rpc: ReturnType<typeof createSolanaRpc>,
  signal: AbortSignal,
  read: <T>(call: () => Promise<T>) => Promise<T>,
): UptoSignaturesRpc & UptoTransactionRpc & PaymentGenesisRpc {
  return {
    getGenesisHash: () => ({
      send: (config) =>
        read(() =>
          rpc.getGenesisHash().send({
            abortSignal: config?.abortSignal
              ? AbortSignal.any([signal, config.abortSignal])
              : signal,
          }),
        ),
    }),
    getSignaturesForAddress: (account, config) => ({
      send: async () => {
        const rows = await read(() =>
          rpc
            .getSignaturesForAddress(account, config)
            .send({ abortSignal: signal }),
        );
        if (!Array.isArray(rows) || rows.length > config.limit)
          return sessionFail(SESSION_CODES.UNVERIFIED);
        return rows;
      },
    }),
    getEpochInfo: (config) => ({
      send: () =>
        read(() => rpc.getEpochInfo(config).send({ abortSignal: signal })),
    }),
    minimumLedgerSlot: () => ({
      send: () =>
        read(() => rpc.minimumLedgerSlot().send({ abortSignal: signal })).then(
          retainedSlot,
        ),
    }),
    getFirstAvailableBlock: () => ({
      send: () =>
        read(() =>
          rpc.getFirstAvailableBlock().send({ abortSignal: signal }),
        ).then(retainedSlot),
    }),
    getAccountInfo: (account, config) => ({
      send: () =>
        read(() =>
          rpc.getAccountInfo(account, config).send({ abortSignal: signal }),
        ),
    }),
    getTransaction: (signature, config) => ({
      send: () =>
        read(() =>
          rpc.getTransaction(signature, config).send({ abortSignal: signal }),
        ),
    }),
  };
}
