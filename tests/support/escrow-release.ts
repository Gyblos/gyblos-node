import {
  getBase58Decoder,
  getU64Encoder,
  type ReadonlyUint8Array,
} from '@solana/kit';
import { UPTO_TOKEN_INSTRUCTIONS, uptoTokenAccount } from 'x402-upto-metered';

import { TOKEN_PROGRAM_ADDRESS } from '@gyblos/config/solana-programs';

const DECIMALS = 6;
const TRANSFER_ACCOUNTS = 4;
const data = (bytes: ReadonlyUint8Array) => getBase58Decoder().decode(bytes);

export async function escrowRelease({
  channelId,
  mint,
  payouts,
}: {
  channelId: string;
  mint: string;
  payouts: readonly { owner: string; amount: string }[];
}) {
  const account = (owner: string) =>
    uptoTokenAccount(owner, mint, TOKEN_PROGRAM_ADDRESS);
  const escrow = await account(channelId);
  const destinations = await Promise.all(
    payouts.map(({ owner }) => account(owner)),
  );
  const accountKeys = [
    ...new Set([
      channelId,
      escrow,
      mint,
      TOKEN_PROGRAM_ADDRESS,
      ...destinations,
    ]),
  ];
  const at = (key: string) => accountKeys.indexOf(key);
  const batch = payouts.flatMap(({ amount }) => {
    const transfer = [
      UPTO_TOKEN_INSTRUCTIONS.TRANSFER_CHECKED,
      ...getU64Encoder().encode(BigInt(amount)),
      DECIMALS,
    ];
    return [TRANSFER_ACCOUNTS, transfer.length, ...transfer];
  });
  const programIdIndex = at(TOKEN_PROGRAM_ADDRESS);
  return {
    accountKeys,
    innerInstructions: [
      {
        index: 0,
        instructions: [
          {
            programIdIndex,
            accounts: destinations.flatMap((destination) => [
              at(escrow),
              at(mint),
              at(destination),
              at(channelId),
            ]),
            data: data(
              Uint8Array.from([UPTO_TOKEN_INSTRUCTIONS.BATCH, ...batch]),
            ),
          },
          {
            programIdIndex,
            accounts: [at(escrow), at(channelId), at(channelId)],
            data: data(Uint8Array.of(UPTO_TOKEN_INSTRUCTIONS.CLOSE_ACCOUNT)),
          },
        ],
      },
    ],
  };
}
