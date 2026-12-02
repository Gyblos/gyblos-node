// RPC projection of actual LiteSVM transactions/account bytes; every send stays inside the synthetic VM.
import assert from 'node:assert/strict';

import {
  address,
  signature as asSignature,
  type Address,
  type createSolanaRpc,
  type Signature,
} from '@solana/kit';

import type { nativeVm } from './paid-native-vm';

export function sessionNativeRpc(vm: Awaited<ReturnType<typeof nativeVm>>) {
  let wrongGenesis = false;
  let hideOriginal = false;
  let wrongFee = false;
  let missingTransactions = false;
  const missingTransactionIds = new Set<string>();
  let incomplete = false;
  let loseSendReply = false;
  let outgoing: (wire: string) => Promise<void> = async () => {};
  const calls: string[] = [];
  const rpc = {
    isBlockhashValid: (value: string) => ({
      send: async () => ({
        context: { slot: vm.slot() },
        value: vm.blockhashValid(value),
      }),
    }),
    getGenesisHash: () => {
      calls.push('getGenesisHash');
      return {
        send: async () =>
          wrongGenesis
            ? 'wrong'
            : vm.network.slice('solana:'.length) + '111111111111',
      };
    },
    getSlot: () => ({ send: async () => vm.slot() }),
    getLatestBlockhash: () => ({
      send: async () => ({
        value: {
          blockhash: vm.hints().recentBlockhash,
          lastValidBlockHeight: BigInt(vm.hints().lastValidBlockHeight),
        },
      }),
    }),
    getEpochInfo: (config: { commitment: string }) => {
      calls.push('getEpochInfo');
      return {
        send: async () => {
          assert.equal(config.commitment, 'finalized');
          return { absoluteSlot: vm.slot(), blockHeight: vm.height() };
        },
      };
    },
    minimumLedgerSlot: () => ({ send: async () => vm.history.oldestSlot }),
    getFirstAvailableBlock: () => ({ send: async () => vm.history.oldestSlot }),
    getSignaturesForAddress: (
      id: Address,
      config: { commitment: string; before?: string; limit: number },
    ) => {
      calls.push('getSignaturesForAddress');
      return {
        send: async () => {
          assert.equal(config.commitment, 'finalized');
          const found = vm.history.signatures(
            id,
            incomplete ? undefined : config.before,
            config.limit,
          );
          return incomplete && found.length
            ? Array.from({ length: config.limit }, () => found[0])
            : found;
        },
      };
    },
    getAccountInfo: (id: Address, config: { commitment: string }) => {
      calls.push('getAccountInfo');
      return {
        send: async () => {
          assert.equal(config.commitment, 'finalized');
          return {
            value: await vm.accountInfo(address(id), vm.network),
            context: { slot: vm.slot() },
          };
        },
      };
    },
    getBlockTime: () => ({ send: async () => vm.blockTime() }),
    getSignatureStatuses: (signatures: Signature[]) => ({
      send: async () => ({
        context: { slot: vm.slot() },
        value: signatures.map((id) =>
          vm.signatureSucceeded(id)
            ? { err: null, confirmationStatus: 'finalized', slot: vm.slot() }
            : null,
        ),
      }),
    }),
    sendTransaction: (wire: string) => ({
      send: async () => {
        await outgoing(wire);
        const sent = await vm.signer.sendTransaction(wire, vm.network);
        if (loseSendReply) throw new Error('Synthetic send reply lost');
        return asSignature(sent);
      },
    }),
    getTransaction: (
      id: Signature,
      config: { encoding: string; commitment: string },
    ) => {
      calls.push('getTransaction');
      return {
        send: async () => {
          assert.equal(config.commitment, 'finalized');
          const found =
            missingTransactions || missingTransactionIds.has(String(id))
              ? undefined
              : vm.history.transaction(id);
          if (!found) return null;
          if (config.encoding === 'base64') {
            const wire = vm.history.encodedTransaction(id);
            return !wire || hideOriginal
              ? null
              : { ...found, transaction: [wire, 'base64'] };
          }
          if (!wrongFee) return found;
          return {
            ...found,
            meta: {
              ...found.meta,
              postTokenBalances: found.meta.postTokenBalances.map((balance) =>
                balance.owner === vm.fee.address
                  ? { ...balance, uiTokenAmount: { amount: '999999' } }
                  : balance,
              ),
            },
          };
        },
      };
    },
  } as unknown as ReturnType<typeof createSolanaRpc>;
  return {
    rpc,
    calls,
    beforeSend: (handler: (wire: string) => Promise<void>) => {
      outgoing = handler;
    },
    loseSendReply: (value: boolean) => {
      loseSendReply = value;
    },
    wrongGenesis: (value: boolean) => {
      wrongGenesis = value;
    },
    hideOriginal: (value: boolean) => {
      hideOriginal = value;
    },
    wrongFee: (value: boolean) => {
      wrongFee = value;
    },
    missingTransactions: (value: boolean) => {
      missingTransactions = value;
    },
    missingTransaction: (id: string, value: boolean) => {
      if (value) missingTransactionIds.add(id);
      else missingTransactionIds.delete(id);
    },
    incomplete: (value: boolean) => {
      incomplete = value;
    },
  };
}
