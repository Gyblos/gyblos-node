// Projects observed native transaction keys/SPL balances into the existing RPC reader contracts.
// Values come from VM account bytes, never from a scenario's expected payout or status.
import assert from 'node:assert/strict';

import {
  getTokenDecoder,
  getTokenSize,
  TOKEN_PROGRAM_ADDRESS,
} from '@solana-program/token';
import {
  getBase58Decoder,
  getBase64EncodedWireTransaction,
  getCompiledTransactionMessageDecoder,
  getSignatureFromTransaction,
  type Address,
  type Signature,
  type Transaction,
} from '@solana/kit';
import { FailedTransactionMetadata, type LiteSVM } from 'litesvm';

function innerInstructions(result: ReturnType<LiteSVM['sendTransaction']>) {
  if (result instanceof FailedTransactionMetadata) return [];
  return result.innerInstructions().map((group, index) => ({
    index,
    instructions: group.map((inner) => {
      const instruction = inner.instruction();
      return {
        programIdIndex: instruction.programIdIndex(),
        accounts: [...instruction.accounts()],
        data: getBase58Decoder().decode(instruction.data()),
      };
    }),
  }));
}
function chainError(result: FailedTransactionMetadata) {
  const failure = result.err();
  if (typeof failure !== 'object' || !('err' in failure))
    return 'SanitizeFailure';
  const detail = failure.err();
  return {
    InstructionError: [
      failure.index,
      typeof detail === 'object' && 'code' in detail
        ? { Custom: detail.code }
        : 'GenericError',
    ],
  };
}

export function nativeHistory(
  vm: Pick<LiteSVM, 'getAccount' | 'getClock' | 'getTransaction'>,
) {
  const balances = (keys: readonly Address[]) =>
    keys.flatMap((key, accountIndex) => {
      const found = vm.getAccount(key);
      if (
        !found.exists ||
        found.programAddress !== TOKEN_PROGRAM_ADDRESS ||
        found.data.length !== getTokenSize()
      )
        return [];
      const token = getTokenDecoder().decode(found.data);
      return [
        {
          accountIndex,
          mint: String(token.mint),
          owner: String(token.owner),
          uiTokenAmount: { amount: String(token.amount) },
        },
      ];
    });
  const before = (transaction: Transaction) => {
    const message = getCompiledTransactionMessageDecoder().decode(
      transaction.messageBytes,
    );
    if ('addressTableLookups' in message)
      assert.equal(message.addressTableLookups?.length ?? 0, 0);
    return {
      signature: getSignatureFromTransaction(transaction),
      keys: message.staticAccounts,
      instructions: ('instructions' in message ? message.instructions : []).map(
        ({ programAddressIndex, accountIndices, data }) => ({
          programIdIndex: programAddressIndex,
          accounts: [...(accountIndices ?? [])],
          data: getBase58Decoder().decode(data ?? new Uint8Array()),
        }),
      ),
      message: Buffer.from(transaction.messageBytes),
      wire: getBase64EncodedWireTransaction(transaction),
      pre: balances(message.staticAccounts),
      slot: vm.getClock().slot,
    };
  };
  type Observed = ReturnType<typeof before> & {
    post: ReturnType<typeof balances>;
    inner: ReturnType<typeof innerInstructions>;
    err: ReturnType<typeof chainError> | null;
  };
  const records = new Map<Signature, Observed>();
  return {
    oldestSlot: vm.getClock().slot,
    encodedTransaction: (signature: Signature) => records.get(signature)?.wire,
    message: (signature: Signature) => {
      const record = records.get(signature);
      return record ? Buffer.from(record.message) : undefined;
    },
    before,
    after(
      observed: ReturnType<typeof before>,
      result: ReturnType<LiteSVM['sendTransaction']>,
    ) {
      if (records.has(observed.signature)) return;
      if (
        result instanceof FailedTransactionMetadata &&
        vm.getTransaction(observed.signature) === null
      )
        return;
      records.set(observed.signature, {
        ...observed,
        post: balances(observed.keys),
        inner: innerInstructions(result),
        err:
          result instanceof FailedTransactionMetadata
            ? chainError(result)
            : null,
      });
    },
    status(signature: Signature) {
      const record = records.get(signature);
      return record ? { err: record.err, slot: record.slot } : null;
    },
    signatures(account: string, beforeSignature?: string, limit = 1000) {
      const found = [...records.values()]
        .reverse()
        .filter((record) => record.keys.some((key) => key === account));
      const start = beforeSignature
        ? found.findIndex((record) => record.signature === beforeSignature) + 1
        : 0;
      return found
        .slice(start, start + limit)
        .map((record) => ({ signature: record.signature, err: record.err }));
    },
    transaction(signature: Signature) {
      const record = records.get(signature);
      return record
        ? {
            meta: {
              err: record.err,
              preTokenBalances: record.pre,
              postTokenBalances: record.post,
              innerInstructions: record.inner,
            },
            transaction: {
              signatures: [record.signature],
              message: {
                accountKeys: record.keys,
                instructions: record.instructions,
              },
            },
          }
        : null;
    },
  };
}

export function advanceSlots(svm: LiteSVM, slots: bigint) {
  const current = svm.getClock();
  current.slot += slots;
  svm.setClock(current);
}
