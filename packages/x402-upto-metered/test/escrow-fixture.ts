import { getBase58Decoder, getU64Encoder } from '@solana/kit';

import {
  createUptoReceiptReader,
  UPTO_TOKEN_INSTRUCTIONS,
  uptoTokenAccount,
  type UptoTransactionRpc,
} from '../src/index';

export const MINT = 'Mint111111111111111111111111111111111111111';
export const CHANNEL = 'Chan111111111111111111111111111111111111111';
export const PAYER = 'Payer11111111111111111111111111111111111111';
export const PAY_TO = 'PayTo11111111111111111111111111111111111111';
export const TREASURY = 'Treas11111111111111111111111111111111111111';
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const SIGNATURE = getBase58Decoder().decode(new Uint8Array(64).fill(7));

const account = (owner: string) => uptoTokenAccount(owner, MINT, TOKEN_PROGRAM);
export const ESCROW = await account(CHANNEL);
export const OTHER_ESCROW = await account(TREASURY);
export const KEYS = [
  PAYER,
  CHANNEL,
  TOKEN_PROGRAM,
  MINT,
  ESCROW,
  await account(PAYER),
  await account(PAY_TO),
  OTHER_ESCROW,
];
const { CLOSE_ACCOUNT, TRANSFER_CHECKED } = UPTO_TOKEN_INSTRUCTIONS;

export function token(
  accounts: string[],
  data: number[],
  program = TOKEN_PROGRAM,
) {
  return {
    programIdIndex: KEYS.indexOf(program),
    accounts: accounts.map((key) => KEYS.indexOf(key)),
    data: getBase58Decoder().decode(Uint8Array.from(data)),
  };
}
export const amount = (value: bigint) => [...getU64Encoder().encode(value)];
export const pay = (to: number, value: bigint, from = ESCROW) =>
  token(
    [from, MINT, KEYS[to]!, CHANNEL],
    [TRANSFER_CHECKED, ...amount(value), 6],
  );
export const close = (escrow = ESCROW) =>
  token([escrow, PAYER, CHANNEL], [CLOSE_ACCOUNT]);
export const [TO_PAYER, TO_SELLER, TO_TREASURY] = [5, 6, 7];
type Inner = ReturnType<typeof token>[];

export const PAID = [
  pay(TO_SELLER, 9n),
  pay(TO_TREASURY, 1n),
  pay(TO_PAYER, 990n),
];
export const CLAIM = [
  { owner: CHANNEL, before: 1000n, after: 0n },
  { owner: PAY_TO, before: 0n, after: 10n },
  { owner: PAYER, before: 0n, after: 990n },
];
export const RELEASED = {
  sellerAtomic: 9n,
  feeAtomic: 1n,
  payerAtomic: 990n,
  payerAccount: false,
};

export function transaction(
  flows: { owner: string; before: bigint | null; after: bigint }[],
  overrides: { err?: unknown; keys?: string[]; inner?: Inner } = {},
) {
  const balance = (flow: { owner: string }, index: number, amount: bigint) => ({
    accountIndex: index,
    mint: MINT,
    owner: flow.owner,
    uiTokenAmount: { amount: String(amount) },
  });
  return {
    meta: {
      err: overrides.err ?? null,
      preTokenBalances: flows.flatMap((flow, index) =>
        flow.before === null ? [] : [balance(flow, index + 1, flow.before)],
      ),
      postTokenBalances: flows.map((flow, index) =>
        balance(flow, index + 1, flow.after),
      ),
      innerInstructions: overrides.inner
        ? [{ index: 0, instructions: overrides.inner }]
        : [],
    },
    transaction: {
      signatures: [SIGNATURE],
      message: { accountKeys: overrides.keys ?? [PAYER, CHANNEL] },
    },
  };
}

export const claimed = () =>
  transaction(CLAIM, { keys: KEYS, inner: [...PAID, close()] });

type RequiredTransaction = Awaited<
  ReturnType<ReturnType<UptoTransactionRpc['getTransaction']>['send']>
>;

export function receiptQuery() {
  return {
    transaction: SIGNATURE,
    channelId: CHANNEL,
    mint: MINT,
    tokenProgram: TOKEN_PROGRAM,
    payer: PAYER,
    payTo: PAY_TO,
    treasury: TREASURY,
  };
}

export function required(found: RequiredTransaction, expectedSuccess = false) {
  return createUptoReceiptReader({
    getTransaction: () => ({ send: async () => found }),
  }).transfer({
    ...receiptQuery(),
    required: !expectedSuccess,
    expectedSuccess,
  });
}
