import { getBase58Encoder, getU64Decoder } from '@solana/kit';

import { UPTO_ERROR_CODES, UPTO_TOKEN_INSTRUCTIONS } from './constants';
import { UptoError } from './errors';
import { uptoTokenAccount } from './withdraw-instructions';

export interface UptoInstruction {
  readonly programIdIndex: number;
  readonly accounts: readonly number[];
  readonly data: string;
}

export interface UptoInnerInstructions {
  readonly instructions: readonly UptoInstruction[];
}

export interface UptoReleaseEvidence {
  outer: readonly UptoInstruction[] | undefined;
  inner: readonly UptoInnerInstructions[] | null | undefined;
  balances: readonly (readonly UptoTokenBalance[] | null | undefined)[];
}

export interface UptoTokenBalance {
  accountIndex?: number;
  mint: string;
  owner?: string;
  uiTokenAmount: { amount: string };
}

export interface UptoEscrowRelease {
  sellerAtomic: bigint;
  feeAtomic: bigint;
  payerAtomic: bigint;
  payerAccount: boolean;
  absentPayerAtomic?: bigint;
}

export interface UptoReleaseQuery {
  channelId: string;
  mint: string;
  tokenProgram: string;
  payer: string;
  payTo: string;
  treasury: string;
}

interface TokenInstruction {
  accounts: readonly (string | undefined)[];
  data: Uint8Array;
}

const { BATCH, CLOSE_ACCOUNT, SET_AUTHORITY, TRANSFER, TRANSFER_CHECKED } =
  UPTO_TOKEN_INSTRUCTIONS;

const unavailable = (): never => {
  throw new UptoError(UPTO_ERROR_CODES.UNAVAILABLE);
};

function unbatched({ accounts, data }: TokenInstruction): TokenInstruction[] {
  if (data[0] !== BATCH) return [{ accounts, data }];
  const found: TokenInstruction[] = [];
  let account = 0;
  let at = 1;
  while (at < data.length) {
    const accountsEnd = account + data[at]!;
    const start = at + 2;
    const end = start + (data[at + 1] ?? data.length);
    if (accountsEnd > accounts.length || end > data.length)
      return unavailable();
    found.push({
      accounts: accounts.slice(account, accountsEnd),
      data: data.subarray(start, end),
    });
    account = accountsEnd;
    at = end;
  }
  return found;
}

function transferred({ accounts, data }: TokenInstruction) {
  const [source, second, third] = accounts;
  const destination =
    data[0] === TRANSFER
      ? second
      : data[0] === TRANSFER_CHECKED
        ? third
        : undefined;
  if (destination === undefined) return undefined;
  return { source, destination, amount: getU64Decoder().decode(data, 1) };
}

function tokenInstructions(
  instructions: readonly UptoInstruction[],
  keys: readonly string[],
  tokenProgram: string,
): TokenInstruction[] {
  return instructions
    .filter(({ programIdIndex }) => keys[programIdIndex] === tokenProgram)
    .flatMap(({ accounts, data }) =>
      unbatched({
        accounts: accounts.map((index) => keys[index]),
        data: Uint8Array.from(getBase58Encoder().encode(data)),
      }),
    );
}

function endedAbsent(
  account: string,
  keys: readonly string[],
  after: UptoReleaseEvidence['balances'][number] | undefined,
) {
  return (
    keys.includes(account) &&
    Array.isArray(after) &&
    after.every(
      ({ accountIndex }: UptoTokenBalance) =>
        accountIndex !== undefined && keys[accountIndex] !== account,
    )
  );
}

export async function uptoEscrowRelease(
  query: UptoReleaseQuery,
  keys: readonly string[],
  { outer, inner, balances }: UptoReleaseEvidence,
): Promise<UptoEscrowRelease | undefined> {
  const account = (owner: string) =>
    uptoTokenAccount(owner, query.mint, query.tokenProgram);
  const escrow = await account(query.channelId);
  if (!keys.includes(escrow)) return undefined;
  if (!Array.isArray(inner)) return unavailable();
  let invoked: TokenInstruction[];
  let direct: TokenInstruction[] | undefined;
  let payouts: ReturnType<typeof transferred>[];
  try {
    invoked = tokenInstructions(
      inner.flatMap(({ instructions }: UptoInnerInstructions) => [
        ...instructions,
      ]),
      keys,
      query.tokenProgram,
    );
    direct = outer
      ? tokenInstructions(outer, keys, query.tokenProgram)
      : undefined;
    payouts = invoked
      .map(transferred)
      .filter((payout) => payout?.source === escrow);
  } catch {
    return unavailable();
  }
  if (
    !invoked.some(
      ({ accounts, data }) =>
        data[0] === CLOSE_ACCOUNT && accounts[0] === escrow,
    )
  )
    return undefined;
  const received = async (owner: string) => {
    const destination = await account(owner);
    return payouts.reduce(
      (total, payout) =>
        payout?.destination === destination ? total + payout.amount : total,
      0n,
    );
  };
  const payer = await account(query.payer);
  const kept =
    direct !== undefined &&
    ![...direct, ...invoked].some(
      ({ accounts, data }) =>
        (data[0] === CLOSE_ACCOUNT || data[0] === SET_AUTHORITY) &&
        accounts[0] === payer,
    );
  const payerAtomic = await received(query.payer);
  return {
    sellerAtomic: await received(query.payTo),
    feeAtomic: await received(query.treasury),
    payerAtomic,
    payerAccount:
      kept &&
      balances.every((listed) =>
        listed?.some(
          ({ accountIndex, owner }) =>
            accountIndex !== undefined &&
            keys[accountIndex] === payer &&
            owner === query.payer,
        ),
      ),
    ...(payerAtomic === 0n &&
      endedAbsent(payer, keys, balances.at(-1)) && {
        absentPayerAtomic: payouts.reduce(
          (total, payout) => total + (payout?.amount ?? 0n),
          0n,
        ),
      }),
  };
}
