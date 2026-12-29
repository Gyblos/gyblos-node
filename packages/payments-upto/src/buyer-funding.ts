import { address } from '@solana/kit';
import { discoverChannelsByRentPayer } from '@x402/svm';
import {
  UPTO_CHANNEL_ACCOUNT,
  UPTO_PROGRAM,
  uptoTokenAccount,
} from 'x402-upto-metered';

import { chainForMint } from '@gyblos/config/chain';
import { COMMITMENT } from '@gyblos/config/network';
import { TOKEN_PROGRAM_ADDRESS } from '@gyblos/config/solana-programs';
import { controlAtomic } from '@gyblos/protocol/control-validation';

import type { UnconfirmedDeposit } from './batch-session-types';
import { readTogether } from './buyer-observation-rpc';
import {
  createBuyerChannelsRpc,
  createBuyerObservationRpc,
  type BuyerObservationFetch,
} from './buyer-observation-transport';
import { CHANNEL_ACCOUNT } from './constants';

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function tokenBalance(value: unknown, payer: string, mint: string) {
  if (value === null) return '0';
  if (
    !record(value) ||
    value.executable !== false ||
    value.owner !== TOKEN_PROGRAM_ADDRESS
  )
    return null;
  const data = value.data;
  if (
    !record(data) ||
    data.program !== 'spl-token' ||
    !record(data.parsed) ||
    data.parsed.type !== 'account'
  )
    return null;
  const info = data.parsed.info;
  if (
    !record(info) ||
    info.owner !== payer ||
    info.mint !== mint ||
    info.state !== 'initialized' ||
    !record(info.tokenAmount)
  )
    return null;
  return controlAtomic(info.tokenAmount.amount);
}
export async function buyerUsdcBalance(
  payer: string,
  rpcUrl: string,
  mint: string,
  fetcher?: BuyerObservationFetch,
): Promise<string | null> {
  try {
    const rpc = createBuyerObservationRpc(rpcUrl, fetcher);
    if ((await rpc.getGenesisHash().send()) !== chainForMint(mint).genesis)
      return null;
    return await paymentTokenBalance(rpc, { buyer: payer, mint });
  } catch {
    return null;
  }
}
export async function buyerSolBalance(
  payer: string,
  rpcUrl: string,
  mint: string,
  fetcher?: BuyerObservationFetch,
): Promise<string | null> {
  try {
    const rpc = createBuyerObservationRpc(rpcUrl, fetcher);
    if ((await rpc.getGenesisHash().send()) !== chainForMint(mint).genesis)
      return null;
    const result = await rpc
      .getAccountInfo(address(payer), {
        commitment: COMMITMENT,
        encoding: 'base64',
      })
      .send();
    return result.value === null
      ? '0'
      : controlAtomic(String(result.value.lamports));
  } catch {
    return null;
  }
}

export interface ChannelDeposit {
  channelId: string;
  heldAtomic: string;
}
export async function buyerChannelDeposits(
  payer: string,
  rpcUrl: string,
  mint: string,
  fetcher?: BuyerObservationFetch,
): Promise<ChannelDeposit[] | null> {
  try {
    const rpc = createBuyerChannelsRpc(rpcUrl, fetcher);
    const chain = chainForMint(mint);
    const ofPayer = [
      { dataSize: CHANNEL_ACCOUNT.bytes },
      {
        memcmp: {
          bytes: address(payer),
          encoding: 'base58',
          offset: CHANNEL_ACCOUNT.payerOffset,
        },
      },
    ] as const;
    const [genesis, found] = await readTogether(
      rpc.getGenesisHash().send(),
      discoverChannelsByRentPayer(
        {
          getProgramAccounts: async (_network, program) =>
            rpc
              .getProgramAccounts(address(program), {
                commitment: COMMITMENT,
                encoding: 'base64',
                filters: ofPayer,
              })
              .send(),
        },
        chain.caip2,
        payer,
      ),
    );
    if (genesis !== chain.genesis) return null;
    return found
      .filter(
        ({ channel }) =>
          channel.payer === payer &&
          channel.mint === mint &&
          channel.status !== UPTO_CHANNEL_ACCOUNT.statuses.DISTRIBUTED &&
          channel.payerWithdrawnAt === 0n,
      )
      .map(({ channelId, channel }) => ({
        channelId,
        heldAtomic: String(channel.deposit - channel.settlement.settled),
      }));
  } catch {
    return null;
  }
}

export async function paymentTokenBalance(
  rpc: Pick<
    ReturnType<typeof createBuyerObservationRpc>,
    'getAccountInfo' | 'getMultipleAccounts'
  >,
  { buyer, mint }: { buyer: string; mint: string },
  signal?: AbortSignal,
  unconfirmed: readonly UnconfirmedDeposit[] = [],
) {
  const account = await uptoTokenAccount(buyer, mint, TOKEN_PROGRAM_ADDRESS);
  const config = { commitment: COMMITMENT, encoding: 'jsonParsed' } as const;
  if (!unconfirmed.length) {
    const result = await rpc
      .getAccountInfo(account, config)
      .send({ abortSignal: signal });
    return tokenBalance(result.value, buyer, mint);
  }
  const { context, value } = await rpc
    .getMultipleAccounts(
      [account, ...unconfirmed.map(({ channelId }) => address(channelId))],
      config,
    )
    .send({ abortSignal: signal });
  const [token, ...channels] = value;
  const balance = tokenBalance(token, buyer, mint);
  if (
    balance === null ||
    channels.length !== unconfirmed.length ||
    typeof context.slot !== 'bigint'
  )
    return null;
  const held = unconfirmed
    .filter(
      ({ openSlot }, index) =>
        channels[index]?.owner !== UPTO_PROGRAM.id &&
        context.slot <=
          BigInt(openSlot) + BigInt(UPTO_CHANNEL_ACCOUNT.openSlotWindow),
    )
    .reduce((total, deposit) => total + BigInt(deposit.depositAtomic), 0n);
  const free = BigInt(balance) - held;
  return String(free > 0n ? free : 0n);
}
