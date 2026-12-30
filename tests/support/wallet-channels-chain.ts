import { address } from '@solana/kit';
import { UPTO_CHANNEL_ACCOUNT } from 'x402-upto-metered';

import { solanaChain } from '@gyblos/config/chain';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { TOKEN_PROGRAM_ADDRESS } from '@gyblos/config/solana-programs';

import { OTHER_PAYER, PAYER } from './desktop-money-case';
import { channelAccount } from './upto-withdraw-chain';

export const mainnet = solanaChain(SOLANA_NETWORKS.MAINNET);
const { OPEN } = UPTO_CHANNEL_ACCOUNT.statuses;

export async function chainChannel({
  payer,
  salt,
  deposit,
  settled = 0n,
  status = OPEN,
  mint = mainnet.usdc,
  payerWithdrawnAt = 0n,
}: {
  payer: string;
  salt: bigint;
  deposit: bigint;
  settled?: bigint;
  status?: number;
  mint?: string;
  payerWithdrawnAt?: bigint;
}) {
  const { channelId, account } = await channelAccount({
    payer: address(payer),
    payee: address(PAYER),
    authorizedSigner: address(PAYER),
    mint: address(mint),
    rentPayer: address(OTHER_PAYER),
    status,
    deposit,
    settled,
    closureStartedAt: 0n,
    payerWithdrawnAt,
    gracePeriod: 900,
    distributionHash: new Uint8Array(32),
    salt,
  });
  return {
    pubkey: channelId,
    account: { ...account, executable: false, lamports: 1, rentEpoch: 0 },
  };
}
type ChainChannel = Awaited<ReturnType<typeof chainChannel>>;

export function network(
  rows: readonly ChainChannel[],
  {
    genesis = mainnet.genesis,
    atomic = '0',
    payer = PAYER,
    slot = 1,
    unscanned = '',
  }: {
    genesis?: string;
    atomic?: string;
    payer?: string;
    slot?: number;
    unscanned?: string;
  } = {},
) {
  const token = {
    owner: TOKEN_PROGRAM_ADDRESS,
    executable: false,
    data: {
      program: 'spl-token',
      parsed: {
        type: 'account',
        info: {
          owner: payer,
          mint: mainnet.usdc,
          state: 'initialized',
          tokenAmount: { amount: atomic },
        },
      },
    },
  };
  const calls: { method: string; params: unknown }[] = [];
  const fetcher = async (_url: string, init?: RequestInit) => {
    const {
      id,
      method,
      params,
    }: { id: string; method: string; params: unknown } = JSON.parse(
      String(init?.body),
    );
    calls.push({ method, params });
    const [first] = Array.isArray(params) ? (params as unknown[]) : [];
    const asked: unknown[] = Array.isArray(first) ? first.slice(1) : [];
    const results: Record<string, unknown> = {
      getGenesisHash: genesis,
      getProgramAccounts: rows
        .filter(({ pubkey }) => pubkey !== unscanned)
        .map(({ pubkey, account }) => ({
          pubkey,
          account: {
            data: [
              Buffer.from(account.data[0], 'base64')
                .subarray(3, 4)
                .toString('base64'),
              'base64',
            ],
          },
        })),
      getMultipleAccounts: {
        context: { slot },
        value: [
          token,
          ...asked.map((id) => rows.find((row) => row.pubkey === id)?.account),
        ],
      },
    };
    return Response.json({ jsonrpc: '2.0', id, result: results[method] });
  };
  return { calls, fetcher };
}
