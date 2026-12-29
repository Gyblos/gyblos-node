import { getTransferInstructionDataEncoder } from '@solana-program/token';
import { getBase58Decoder } from '@solana/kit';
import { uptoTokenAccount } from 'x402-upto-metered';

import { MAINNET_USDC } from '@gyblos/config/network';
import { TOKEN_PROGRAM_ADDRESS } from '@gyblos/config/solana-programs';

import { escrowRelease } from './escrow-release';
import { PROGRAM } from './metrics-collector-chain';

interface Release {
  channel: string;
  signature: string;
  payouts: { owner: string; amount: string }[];
  balances: Record<string, unknown>;
  prefix: { data: string }[];
  data: string;
  wrongInstruction?: boolean;
  forwardTo?: string;
}
export async function distribution(input: Release) {
  const { channel, signature, payouts, balances, prefix, data, forwardTo } =
    input;
  const trace = await escrowRelease({
    channelId: channel,
    mint: MAINNET_USDC,
    payouts,
  });
  const keys = [...trace.accountKeys, PROGRAM];
  const programIdIndex = keys.indexOf(PROGRAM);
  const instructions = [
    ...prefix.map((item) => ({
      programIdIndex,
      accounts: [],
      data: item.data,
    })),
    { programIdIndex, accounts: [keys.indexOf(channel)], data },
  ];
  if (forwardTo) {
    const diverted = payouts[1]!;
    const account = (owner: string) =>
      uptoTokenAccount(owner, MAINNET_USDC, TOKEN_PROGRAM_ADDRESS);
    const destination = await account(forwardTo);
    keys.push(destination, diverted.owner);
    instructions.push({
      programIdIndex: keys.indexOf(TOKEN_PROGRAM_ADDRESS),
      accounts: [
        keys.indexOf(await account(diverted.owner)),
        keys.indexOf(destination),
        keys.indexOf(diverted.owner),
      ],
      data: getBase58Decoder().decode(
        getTransferInstructionDataEncoder().encode({
          amount: BigInt(diverted.amount),
        }),
      ),
    });
  }
  return {
    slot: 2,
    transaction: {
      signatures: [signature],
      message: { accountKeys: keys, instructions },
    },
    meta: {
      err: null,
      ...balances,
      innerInstructions: [
        {
          ...trace.innerInstructions[0]!,
          index: prefix.length + (input.wrongInstruction ? 1 : 0),
        },
      ],
    },
  };
}
