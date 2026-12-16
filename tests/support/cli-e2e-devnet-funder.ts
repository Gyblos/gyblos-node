import { getTransferSolInstruction } from '@solana-program/system';
import {
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstructionAsync,
  getTransferCheckedInstruction,
} from '@solana-program/token';
import { address, type Instruction } from '@solana/kit';

import { TOKEN_PROGRAM_ADDRESS } from '@gyblos/config';
import { SOLANA_CHAINS } from '@gyblos/config/chain';
import {
  COMMITMENT,
  DEVNET_GENESIS,
  SOLANA_NETWORKS,
} from '@gyblos/config/network';
import { chainClient } from '@gyblos/lab-harness/batch-channel/chain';
import { devnetKeys } from '@gyblos/lab-harness/batch-channel/devnet';

import { DEVNET_E2E } from './cli-e2e-devnet-chain';

const DEVNET = SOLANA_CHAINS[SOLANA_NETWORKS.DEVNET];
const USDC_DECIMALS = 6;
const FEE_RESERVE_LAMPORTS = 10_000_000n;

export function devnetFundingNeeds(
  facilitator: string,
  buyer: string,
): FundingNeed[] {
  return [
    {
      label: 'seller facilitator',
      owner: facilitator,
      lamports: DEVNET_E2E.sellerLamports,
      tokens: 0n,
    },
    {
      label: 'buyer wallet',
      owner: buyer,
      lamports: DEVNET_E2E.buyerLamports,
      tokens: DEVNET_E2E.buyerTokens,
    },
  ];
}

export type FundingNeed = {
  label: string;
  owner: string;
  lamports: bigint;
  tokens: bigint;
};

export async function fundFromLabFunder(rpcUrl: string, needs: FundingNeed[]) {
  const chain = chainClient(rpcUrl);
  if ((await chain.rpc<string>('getGenesisHash', [])) !== DEVNET_GENESIS)
    throw new Error('the RPC is not devnet');
  const { funder } = await devnetKeys(process.env);
  const mint = address(DEVNET.usdc);
  const [source] = await findAssociatedTokenPda({
    owner: funder.address,
    mint,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });
  async function usdcOf(owner: string) {
    const { value } = await chain.rpc<{
      value: {
        account: {
          data: { parsed: { info: { tokenAmount: { amount: string } } } };
        };
      }[];
    }>('getTokenAccountsByOwner', [
      owner,
      { mint },
      { encoding: 'jsonParsed', commitment: COMMITMENT },
    ]);
    return value.reduce(
      (sum, entry) =>
        sum + BigInt(entry.account.data.parsed.info.tokenAmount.amount),
      0n,
    );
  }
  let sol = await chain.solBalance(funder.address);
  let usdc = await usdcOf(funder.address);
  const uncovered: string[] = [];
  for (const need of needs) {
    const owner = address(need.owner);
    const lamports = need.lamports - (await chain.solBalance(owner));
    const tokens = need.tokens - (await usdcOf(owner));
    const sendLamports =
      lamports > 0n && lamports + FEE_RESERVE_LAMPORTS <= sol;
    const sendTokens = tokens > 0n && tokens <= usdc;
    if ((lamports > 0n && !sendLamports) || (tokens > 0n && !sendTokens))
      uncovered.push(need.label);
    const instructions: Instruction[] = [];
    if (sendLamports)
      instructions.push(
        getTransferSolInstruction({
          source: funder,
          destination: owner,
          amount: lamports,
        }),
      );
    if (sendTokens) {
      const [destination] = await findAssociatedTokenPda({
        owner,
        mint,
        tokenProgram: TOKEN_PROGRAM_ADDRESS,
      });
      instructions.push(
        await getCreateAssociatedTokenIdempotentInstructionAsync({
          payer: funder,
          owner,
          mint,
        }),
        getTransferCheckedInstruction({
          source,
          mint,
          destination,
          authority: funder,
          amount: tokens,
          decimals: USDC_DECIMALS,
        }),
      );
    }
    if (instructions.length) await chain.send(funder, instructions);
    if (sendLamports) sol -= lamports;
    if (sendTokens) usdc -= tokens;
  }
  return { funder: funder.address, uncovered };
}
