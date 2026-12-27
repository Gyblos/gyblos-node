// The buyer's view of a channel transaction, from its token balances: a deposit that funded the escrow
// to the ceiling, or a final claim that emptied it, with what payTo, the fee treasury and the payer
// received and the charge as the escrow's outflow minus the refund. No Gyblos imports.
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
import { hasUptoTransactionStatus } from './transaction-status';
import { isUptoU64 } from './u64';

interface TokenBalance {
  mint: string;
  owner?: string;
  uiTokenAmount: { amount: string };
}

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
    preTokenBalances?: readonly TokenBalance[] | null;
    postTokenBalances?: readonly TokenBalance[] | null;
    loadedAddresses?: {
      writable: readonly string[];
      readonly: readonly string[];
    };
  } | null;
  transaction: {
    signatures: readonly string[];
    message: { accountKeys: readonly string[] };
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

export interface UptoReceiptQuery {
  transaction: string;
  channelId: string;
  mint: string;
  maxAtomic: string;
  payer: string;
  payTo: string;
  treasury: string;
  required?: boolean;
  expectedSuccess?: boolean;
}

export interface UptoSettlementShown {
  channelId: string;
  chargedAtomic: string;
  refundedAtomic: string;
  sellerAtomic: string;
  feeAtomic: string;
}

// An owner's total balance of the mint, before or after; a missing account holds nothing.
function held(
  balances: readonly TokenBalance[] | null | undefined,
  owner: string,
  mint: string,
): bigint {
  return (balances ?? [])
    .filter((entry) => entry.owner === owner && entry.mint === mint)
    .reduce((total, entry) => total + BigInt(entry.uiTokenAmount.amount), 0n);
}

// What one transaction did to the channel: a final claim's settlement, and whether it funded the escrow.
export interface UptoChannelTransfer {
  settled: UptoSettlementShown | undefined;
  deposited: boolean;
  increased: boolean;
  decreased: boolean;
}

const NO_TRANSFER: UptoChannelTransfer = {
  settled: undefined,
  deposited: false,
  increased: false,
  decreased: false,
};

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
  return meta;
}

export function createUptoReceiptReader(
  rpc: UptoTransactionRpc,
  commitment: UptoCommitment = UPTO_COMMITMENT,
) {
  const transfer = async (
    input: UptoReceiptQuery,
  ): Promise<UptoChannelTransfer> => {
    const query: UptoReceiptQuery = {
      transaction: input.transaction,
      channelId: input.channelId,
      mint: input.mint,
      maxAtomic: input.maxAtomic,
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
    const meta = channelMetadata(found, query);
    if (!meta) return { ...NO_TRANSFER };
    const change = (owner: string) =>
      held(meta.postTokenBalances, owner, query.mint) -
      held(meta.preTokenBalances, owner, query.mint);
    const before = held(meta.preTokenBalances, query.channelId, query.mint);
    const after = held(meta.postTokenBalances, query.channelId, query.mint);
    const ceiling = BigInt(query.maxAtomic);
    const deposited = before < after && after >= ceiling;
    const increased = before < after;
    const decreased = before > after;
    const seller = change(query.payTo);
    const fee = change(query.treasury);
    const refund = change(query.payer);
    // A final claim empties an escrow funded to at least the ceiling and only ever pays out. A top-up
    // makes the outflow larger than the ceiling; a refund the program redirected away from the payer
    // shows as a larger charge, never a smaller one.
    const outflow = before - after;
    if (
      before < ceiling ||
      after !== 0n ||
      seller < 0n ||
      fee < 0n ||
      refund < 0n ||
      refund > outflow
    )
      return { settled: undefined, deposited, increased, decreased };
    return {
      deposited,
      increased,
      decreased,
      settled: {
        channelId: query.channelId,
        chargedAtomic: String(outflow - refund),
        refundedAtomic: String(refund),
        sellerAtomic: String(seller),
        feeAtomic: String(fee),
      },
    };
  };
  return {
    transfer,
    async settlement(
      query: UptoReceiptQuery,
    ): Promise<UptoSettlementShown | undefined> {
      return (await transfer(query)).settled;
    },
  };
}
