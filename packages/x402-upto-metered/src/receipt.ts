import {
  signature as asSignature,
  isAddress,
  type Signature,
} from '@solana/kit';

import {
  UPTO_COMMITMENT,
  UPTO_ERROR_CODES,
  type UptoCommitment,
} from './constants';
import { UptoError } from './errors';
import {
  uptoEscrowRelease,
  type UptoEscrowRelease,
  type UptoInnerInstructions,
  type UptoInstruction,
  type UptoReleaseQuery,
  type UptoTokenBalance,
} from './escrow-release';
import { hasUptoTransactionStatus } from './transaction-status';
import { isUptoU64 } from './u64';

export function hasUptoTokenAttribution(
  value: unknown,
): value is { owner: string; mint: string } {
  return (
    !!value &&
    typeof value === 'object' &&
    'owner' in value &&
    typeof value.owner === 'string' &&
    isAddress(value.owner) &&
    'mint' in value &&
    typeof value.mint === 'string' &&
    isAddress(value.mint)
  );
}

export function hasUptoTokenAmount(value: unknown) {
  if (!value || typeof value !== 'object' || !('uiTokenAmount' in value))
    return false;
  const amount = value.uiTokenAmount;
  return (
    !!amount &&
    typeof amount === 'object' &&
    'amount' in amount &&
    isUptoU64(amount.amount)
  );
}

function attributedBalances(balances: unknown) {
  return (
    Array.isArray(balances) &&
    balances.every(
      (balance: unknown) =>
        hasUptoTokenAttribution(balance) && hasUptoTokenAmount(balance),
    )
  );
}

type FoundTransaction = {
  meta: {
    err: unknown;
    preTokenBalances?: readonly UptoTokenBalance[] | null;
    postTokenBalances?: readonly UptoTokenBalance[] | null;
    loadedAddresses?: {
      writable: readonly string[];
      readonly: readonly string[];
    };
    innerInstructions?: readonly UptoInnerInstructions[] | null;
  } | null;
  transaction: {
    signatures: readonly string[];
    message: {
      accountKeys: readonly string[];
      instructions?: readonly UptoInstruction[];
    };
  };
} | null;

// The slice of a @solana/kit RPC the reader uses.
export interface UptoTransactionRpc {
  getTransaction(
    signature: Signature,
    config: {
      commitment: UptoCommitment;
      encoding: 'json';
      maxSupportedTransactionVersion: 0;
    },
  ): { send(): Promise<FoundTransaction> };
}

export interface UptoReceiptQuery extends UptoReleaseQuery {
  transaction: string;
  required?: boolean;
  expectedSuccess?: boolean;
}

// An owner's total balance of the mint, before or after; a missing account holds nothing.
function held(
  balances: readonly UptoTokenBalance[] | null | undefined,
  owner: string,
  mint: string,
): bigint {
  return (balances ?? [])
    .filter((entry) => entry.owner === owner && entry.mint === mint)
    .reduce((total, entry) => total + BigInt(entry.uiTokenAmount.amount), 0n);
}

export interface UptoChannelTransfer {
  released?: UptoEscrowRelease;
  increased: boolean;
}

function channelMetadata(found: FoundTransaction, query: UptoReceiptQuery) {
  const required = query.required || query.expectedSuccess;
  const meta = found?.meta;
  if (!found || !meta) {
    if (required) throw new UptoError(UPTO_ERROR_CODES.UNAVAILABLE);
    return;
  }
  const signatures = found.transaction?.signatures;
  if (!Array.isArray(signatures) || signatures[0] !== query.transaction) {
    if (required) throw new UptoError(UPTO_ERROR_CODES.UNAVAILABLE);
    return;
  }
  if (
    required &&
    !hasUptoTransactionStatus(
      meta,
      query.expectedSuccess ? { err: null } : undefined,
    )
  )
    throw new UptoError(UPTO_ERROR_CODES.UNAVAILABLE);
  if (meta.err !== null) return;
  const keys = [
    found.transaction?.message?.accountKeys,
    meta.loadedAddresses?.writable,
    meta.loadedAddresses?.readonly,
  ];
  if (
    !keys.some(
      (group) => Array.isArray(group) && group.includes(query.channelId),
    )
  ) {
    if (query.expectedSuccess)
      throw new UptoError(UPTO_ERROR_CODES.UNAVAILABLE);
    return;
  }
  if (
    required &&
    (!attributedBalances(meta.preTokenBalances) ||
      !attributedBalances(meta.postTokenBalances))
  )
    throw new UptoError(UPTO_ERROR_CODES.UNAVAILABLE);
  return {
    meta,
    keys: keys.flatMap((group) => group ?? []),
    outer: found.transaction.message.instructions,
  };
}

export function createUptoReceiptReader(
  rpc: UptoTransactionRpc,
  commitment: UptoCommitment = UPTO_COMMITMENT,
) {
  return {
    async transfer(input: UptoReceiptQuery): Promise<UptoChannelTransfer> {
      const query: UptoReceiptQuery = {
        transaction: input.transaction,
        channelId: input.channelId,
        mint: input.mint,
        tokenProgram: input.tokenProgram,
        payer: input.payer,
        payTo: input.payTo,
        treasury: input.treasury,
        required: input.required,
        expectedSuccess: input.expectedSuccess,
      };
      let found: FoundTransaction;
      try {
        found = await rpc
          .getTransaction(asSignature(query.transaction), {
            commitment,
            encoding: 'json',
            maxSupportedTransactionVersion: 0,
          })
          .send();
      } catch {
        throw new UptoError(UPTO_ERROR_CODES.UNAVAILABLE);
      }
      const read = channelMetadata(found, query);
      if (!read) return { increased: false };
      const { meta, keys, outer } = read;
      const released = await uptoEscrowRelease(query, keys, {
        outer,
        inner: meta.innerInstructions,
        balances: [meta.preTokenBalances, meta.postTokenBalances],
      });
      return {
        increased:
          held(meta.preTokenBalances, query.channelId, query.mint) <
          held(meta.postTokenBalances, query.channelId, query.mint),
        ...(released ? { released } : {}),
      };
    },
  };
}
