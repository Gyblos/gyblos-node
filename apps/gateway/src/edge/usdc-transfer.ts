import {
  getTransferCheckedInstructionDataDecoder,
  getTransferInstructionDataDecoder,
  TOKEN_PROGRAM_ADDRESS,
  TRANSFER_CHECKED_DISCRIMINATOR,
  TRANSFER_DISCRIMINATOR,
} from '@solana-program/token';
import { getBase58Encoder } from '@solana/kit';
import { z } from 'zod';

import { MAINNET_USDC } from '@gyblos/config/network';

import { CREDITS, LIMITS } from '../constants';
import type { Order } from './ledger';

const index = z.int().nonnegative();
const balance = z.object({
  accountIndex: index,
  mint: z.string(),
  owner: z.string().optional(),
  programId: z.string().optional(),
  uiTokenAmount: z.object({
    amount: z.string().regex(/^[0-9]{1,20}$/),
    decimals: index,
  }),
});
const instruction = z.object({
  programIdIndex: index,
  accounts: z.array(index),
  data: z.string(),
});
const transaction = z.object({
  blockTime: index,
  slot: index,
  transaction: z.object({
    signatures: z.array(z.string()),
    message: z.object({
      accountKeys: z.array(z.string()),
      instructions: z.array(instruction),
      header: z.object({
        numRequiredSignatures: index,
        numReadonlySignedAccounts: index,
        numReadonlyUnsignedAccounts: index,
      }),
    }),
  }),
  meta: z.object({
    err: z.null(),
    loadedAddresses: z
      .object({ readonly: z.array(z.string()), writable: z.array(z.string()) })
      .optional(),
    preTokenBalances: z.array(balance),
    postTokenBalances: z.array(balance),
  }),
});
type Balance = z.infer<typeof balance>;
type Transaction = z.infer<typeof transaction>;
function tokens(row: Balance | undefined, recipient: string | null) {
  if (
    !row ||
    row.mint !== MAINNET_USDC ||
    row.owner !== recipient ||
    row.programId !== TOKEN_PROGRAM_ADDRESS ||
    row.uiTokenAmount.decimals !== CREDITS.digits
  )
    return null;
  return BigInt(row.uiTokenAmount.amount);
}
function received(
  tx: Transaction,
  recipient: string | null,
  to: number,
  amount: bigint,
) {
  const before = tx.meta.preTokenBalances.find(
    (row) => row.accountIndex === to,
  );
  const after = tx.meta.postTokenBalances.find(
    (row) => row.accountIndex === to,
  );
  const pre = before ? tokens(before, recipient) : 0n;
  const post = tokens(after, recipient);
  return pre !== null && post !== null && post - pre === amount;
}
function transferAccounts(tx: Transaction, referenceKey: string, ata: string) {
  const { accountKeys, header } = tx.transaction.message;
  const {
    numRequiredSignatures: signers,
    numReadonlySignedAccounts: readOnlySigners,
    numReadonlyUnsignedAccounts: readOnlyOthers,
  } = header;
  if (
    signers !== tx.transaction.signatures.length ||
    readOnlySigners >= signers ||
    signers + readOnlyOthers > accountKeys.length
  )
    return;
  const loaded = tx.meta.loadedAddresses;
  const keys = [
    ...accountKeys,
    ...(loaded?.writable ?? []),
    ...(loaded?.readonly ?? []),
  ];
  const writable = (key: number) => {
    if (key < signers) return key < signers - readOnlySigners;
    if (key < accountKeys.length)
      return key < accountKeys.length - readOnlyOthers;
    return key < accountKeys.length + (loaded?.writable.length ?? 0);
  };
  const reference = keys.indexOf(referenceKey);
  const to = keys.indexOf(ata);
  if (reference < signers || writable(reference) || to < 0 || !writable(to))
    return;
  return { keys, reference, to, signers, writable };
}
function matchesInstruction(
  transfer: z.infer<typeof instruction>,
  target: NonNullable<ReturnType<typeof transferAccounts>>,
  amount: bigint,
) {
  const { keys, reference, to, signers, writable } = target;
  const { accounts, data } = transfer;
  const authority = accounts[accounts.length - 2];
  const source = accounts[0];
  if (
    keys[transfer.programIdIndex] !== TOKEN_PROGRAM_ADDRESS ||
    accounts.at(-1) !== reference ||
    authority === undefined ||
    authority >= signers ||
    source === undefined ||
    source === to ||
    !writable(source) ||
    data.length > CREDITS.maxEncodedInstruction ||
    !/^[1-9A-HJ-NP-Za-km-z]+$/.test(data)
  )
    return false;
  const bytes = getBase58Encoder().encode(data);
  const checked = getTransferCheckedInstructionDataDecoder();
  if (
    bytes[0] === TRANSFER_CHECKED_DISCRIMINATOR &&
    bytes.length === checked.fixedSize
  ) {
    const parsed = checked.decode(bytes);
    return (
      accounts.length === CREDITS.checkedAccounts &&
      accounts[2] === to &&
      keys[accounts[1] ?? -1] === MAINNET_USDC &&
      parsed.amount === amount &&
      parsed.decimals === CREDITS.digits
    );
  }
  const simple = getTransferInstructionDataDecoder();
  return (
    bytes[0] === TRANSFER_DISCRIMINATOR &&
    bytes.length === simple.fixedSize &&
    accounts.length === CREDITS.transferAccounts &&
    accounts[1] === to &&
    simple.decode(bytes).amount === amount
  );
}
export function matchesTransfer(
  value: unknown,
  order: Order,
  ata: string,
  signature: string,
  slot: number,
) {
  const parsed = transaction.safeParse(value);
  if (!parsed.success || !order.reference) return false;
  const tx = parsed.data;
  if (
    tx.slot !== slot ||
    tx.transaction.signatures[0] !== signature ||
    tx.blockTime + CREDITS.clockTolerance < order.created / LIMITS.second ||
    tx.blockTime > Date.now() / LIMITS.second + CREDITS.clockTolerance
  )
    return false;
  const target = transferAccounts(tx, order.reference, ata);
  if (!target) return false;
  const amount = BigInt(order.cents * CREDITS.microsPerCent);
  return (
    received(tx, order.recipient, target.to, amount) &&
    tx.transaction.message.instructions.some((transfer) =>
      matchesInstruction(transfer, target, amount),
    )
  );
}
