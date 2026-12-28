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

export const CONFIRMED_ACCOUNT_READ = 'getAccountInfo:confirmed';

export function sessionNativeRpc(vm: Awaited<ReturnType<typeof nativeVm>>) {
  let wrongGenesis = false;
  let hideOriginal = false;
  let missingTransactions = false;
  const missingTransactionIds = new Set<string>();
  const unlisted = new Set<string>();
  const omitted = new Set<string>();
  const unreadable = new Set<string>();
  let incomplete = false;
  let failReceipts = false;
  let hideReceipts = false;
  let beforeReceipt: () => Promise<void> = async () => {};
  let loseSendReply = false;
  let loseBlockhash = false;
  let outgoing: (wire: string) => Promise<void> = async () => {};
  const snapshots = new Map<
    string,
    Awaited<ReturnType<typeof vm.accountInfo>>
  >();
  const frozen = new Set<string>();
  let beforeAccount: () => Promise<void> = async () => {};
  const calls: string[] = [];
  const methods = {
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
      send: async () => {
        if (loseBlockhash) throw new Error('Synthetic blockhash read lost');
        return {
          value: {
            blockhash: vm.hints().recentBlockhash,
            lastValidBlockHeight: BigInt(vm.hints().lastValidBlockHeight),
          },
        };
      },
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
          const found = vm.history
            .signatures(
              id,
              incomplete ? undefined : config.before,
              config.limit,
            )
            .filter(
              ({ signature }) =>
                !unlisted.has(signature) && !omitted.has(signature),
            );
          return incomplete && found.length
            ? Array.from({ length: config.limit }, () => found[0])
            : found;
        },
      };
    },
    getBalance: (id: Address) => ({
      send: async () => ({
        context: { slot: vm.slot() },
        value: BigInt(
          (await vm.accountInfo(address(id), vm.network))?.lamports ?? 0,
        ),
      }),
    }),
    getMinimumBalanceForRentExemption: (bytes: bigint) => ({
      send: async () => vm.rentExemption(BigInt(bytes)),
    }),
    getAccountInfo: (id: Address, config: { commitment: string }) => {
      const confirmed = config.commitment === 'confirmed';
      calls.push(confirmed ? CONFIRMED_ACCOUNT_READ : 'getAccountInfo');
      return {
        send: async () => {
          if (!confirmed) {
            assert.equal(config.commitment, 'finalized');
            await beforeAccount();
          }
          return {
            value:
              frozen.has(id) && snapshots.has(id)
                ? snapshots.get(id)
                : await vm.accountInfo(address(id), vm.network),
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
          if (unreadable.has(String(id)))
            throw new Error('Synthetic unsupported transaction version');
          const found =
            missingTransactions ||
            missingTransactionIds.has(String(id)) ||
            unlisted.has(String(id))
              ? undefined
              : vm.history.transaction(id);
          if (!found) return null;
          if (config.encoding === 'base64') {
            const wire = vm.history.encodedTransaction(id);
            return !wire || hideOriginal
              ? null
              : { ...found, transaction: [wire, 'base64'] };
          }
          await beforeReceipt();
          if (failReceipts) throw new Error('Synthetic receipt read failed');
          if (hideReceipts) return null;
          return found;
        },
      };
    },
  };
  const rpc = methods as unknown as ReturnType<typeof createSolanaRpc>;
  return {
    rpc,
    getTransaction: methods.getTransaction,
    calls,
    beforeAccountRead: (handler: () => Promise<void>) => {
      beforeAccount = handler;
    },
    snapshotAccount: async (id: string) => {
      snapshots.set(id, await vm.accountInfo(address(id), vm.network));
    },
    patchAccountData: (id: string, patch: (data: Buffer) => void) => {
      const found = snapshots.get(id);
      assert.ok(found);
      const data = Buffer.from(found.data[0], 'base64');
      patch(data);
      snapshots.set(id, {
        ...found,
        data: [data.toString('base64'), 'base64'],
      });
    },
    freezeAccount: (id: string) => {
      assert.ok(snapshots.has(id));
      frozen.add(id);
    },
    unfreezeAccount: (id: string) => {
      frozen.delete(id);
    },
    beforeSend: (handler: (wire: string) => Promise<void>) => {
      outgoing = handler;
    },
    loseSendReply: (value: boolean) => {
      loseSendReply = value;
    },
    loseBlockhash: (value: boolean) => {
      loseBlockhash = value;
    },
    wrongGenesis: (value: boolean) => {
      wrongGenesis = value;
    },
    hideOriginal: (value: boolean) => {
      hideOriginal = value;
    },
    hideTransaction: (id: string, value: boolean) => {
      if (value) unlisted.add(id);
      else unlisted.delete(id);
    },
    missingTransactions: (value: boolean) => {
      missingTransactions = value;
    },
    missingTransaction: (id: string, value: boolean) => {
      if (value) missingTransactionIds.add(id);
      else missingTransactionIds.delete(id);
    },
    omitFromList: (id: string) => void omitted.add(id),
    failTransaction: (id: string) => void unreadable.add(id),
    incomplete: (value: boolean) => {
      incomplete = value;
    },
    failReceipts: (value: boolean) => {
      failReceipts = value;
    },
    hideReceipts: (value: boolean) => {
      hideReceipts = value;
    },
    beforeReceiptRead: (handler: () => Promise<void>) => {
      beforeReceipt = handler;
    },
  };
}
