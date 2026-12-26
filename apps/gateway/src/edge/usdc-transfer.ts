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
  tx: z.infer<typeof transaction>,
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
function matchesInstruction(
  transfer: z.infer<typeof instruction>,
  keys: string[],
  reference: number,
  to: number,
  amount: bigint,
) {
  const { accounts, data } = transfer;
  if (
    keys[transfer.programIdIndex] !== TOKEN_PROGRAM_ADDRESS ||
    accounts.at(-1) !== reference ||
    accounts[0] === to ||
    data.length > CREDITS.maxEncodedInstruction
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
    tx.blockTime + CREDITS.clockTolerance < order.created / LIMITS.second
  )
    return false;
  const { accountKeys, instructions, header } = tx.transaction.message;
  const loaded = tx.meta.loadedAddresses;
  const keys = [
    ...accountKeys,
    ...(loaded?.writable ?? []),
    ...(loaded?.readonly ?? []),
  ];
  const reference = keys.indexOf(order.reference);
  const to = keys.indexOf(ata);
  const readOnly =
    reference < accountKeys.length
      ? reference >= accountKeys.length - header.numReadonlyUnsignedAccounts &&
        reference >= header.numRequiredSignatures
      : reference >= accountKeys.length + (loaded?.writable.length ?? 0);
  if (!readOnly || reference < 0 || to < 0 || reference === to) return false;
  const amount = BigInt(order.cents * CREDITS.microsPerCent);
  return (
    received(tx, order.recipient, to, amount) &&
    instructions.some((transfer) =>
      matchesInstruction(transfer, keys, reference, to, amount),
    )
  );
}
