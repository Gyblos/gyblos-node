import { address } from '@solana/kit';
import { CHANNEL_ACCOUNT_SIZE, discoverChannelsByRentPayer } from '@x402/svm';
import {
  UPTO_CHANNEL_ACCOUNT,
  UPTO_PROGRAM,
  uptoTokenAccount,
} from 'x402-upto-metered';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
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
import { BUYER_CHANNELS_READ_MS, CHANNEL_ACCOUNT } from './constants';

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

export interface WalletChannels {
  wallet: { payer: string; balanceAtomic: string } | null;
  channels: { channelId: string; depositAtomic: string; heldAtomic: string }[];
  returned: string[];
}
export interface AskedChannel {
  channelId: string;
  openSlot?: number;
}
type ChannelsRpc = ReturnType<typeof createBuyerChannelsRpc>;

async function channelAddresses(
  rpc: ChannelsRpc,
  payer: string,
  abortSignal: AbortSignal,
) {
  const found = await rpc
    .getProgramAccounts(address(UPTO_PROGRAM.id), {
      commitment: COMMITMENT,
      encoding: 'base64',
      dataSlice: { offset: CHANNEL_ACCOUNT.statusOffset, length: 1 },
      filters: [
        { dataSize: CHANNEL_ACCOUNT_SIZE },
        {
          memcmp: {
            bytes: address(payer),
            encoding: 'base58',
            offset: CHANNEL_ACCOUNT.payerOffset,
          },
        },
      ],
    })
    .send({ abortSignal });
  return found.flatMap(({ pubkey, account }) =>
    Buffer.from(account.data[0], 'base64')[0] ===
    UPTO_CHANNEL_ACCOUNT.statuses.DISTRIBUTED
      ? []
      : [pubkey],
  );
}

async function walletSnapshot(
  rpc: ChannelsRpc,
  {
    payer,
    mint,
    known,
  }: { payer: string; mint: string; known: readonly AskedChannel[] },
  abortSignal: AbortSignal,
) {
  const found = await channelAddresses(rpc, payer, abortSignal);
  const ids = [
    ...new Set([...found, ...known.map(({ channelId }) => address(channelId))]),
  ];
  if (ids.length > BATCH_SESSION_DEFAULTS.maxWalletChannels) return null;
  const token = await uptoTokenAccount(payer, mint, TOKEN_PROGRAM_ADDRESS);
  const { context, value } = await rpc
    .getMultipleAccounts([token, ...ids], {
      commitment: COMMITMENT,
      encoding: 'jsonParsed',
    })
    .send({ abortSignal });
  const [wallet, ...accounts] = value;
  const balanceAtomic = tokenBalance(wallet, payer, mint);
  if (balanceAtomic === null || accounts.length !== ids.length) return null;
  const rows = accounts.flatMap((account, index) =>
    account && Array.isArray(account.data)
      ? [{ pubkey: ids[index]!, account: { ...account, data: account.data } }]
      : [],
  );
  return { balanceAtomic, rows, slot: context.slot };
}

function returnedChannels(
  known: readonly AskedChannel[],
  rows: readonly { pubkey: string }[],
  slot: bigint,
) {
  const present = new Set(rows.map(({ pubkey }) => pubkey));
  return known
    .filter(
      ({ channelId, openSlot }) =>
        present.has(channelId) ||
        (openSlot !== undefined &&
          slot > BigInt(openSlot + UPTO_CHANNEL_ACCOUNT.openSlotWindow)),
    )
    .map(({ channelId }) => channelId);
}

export async function buyerWalletChannels(
  payer: string,
  rpcUrl: string,
  mint: string,
  fetcher?: BuyerObservationFetch,
  known: readonly AskedChannel[] = [],
): Promise<WalletChannels | null> {
  try {
    const rpc = createBuyerChannelsRpc(rpcUrl, fetcher);
    const chain = chainForMint(mint);
    const abortSignal = AbortSignal.timeout(BUYER_CHANNELS_READ_MS);
    const [genesis, snapshot] = await readTogether(
      rpc.getGenesisHash().send({ abortSignal }),
      walletSnapshot(rpc, { payer, mint, known }, abortSignal),
    );
    if (genesis !== chain.genesis || !snapshot) return null;
    const found = await discoverChannelsByRentPayer(
      { getProgramAccounts: async () => snapshot.rows },
      chain.caip2,
      payer,
    );
    const held = found
      .filter(
        ({ channel }) =>
          channel.payer === payer &&
          channel.mint === mint &&
          channel.status !== UPTO_CHANNEL_ACCOUNT.statuses.DISTRIBUTED &&
          channel.payerWithdrawnAt === 0n,
      )
      .map(({ channelId, channel }) => ({
        channelId,
        depositAtomic: String(channel.deposit),
        heldAtomic: channel.deposit - channel.settlement.settled,
      }));
    if (held.some(({ heldAtomic }) => heldAtomic < 0n)) return null;
    const channels = held.map(({ heldAtomic, ...row }) => ({
      ...row,
      heldAtomic: String(heldAtomic),
    }));
    const { balanceAtomic, rows, slot } = snapshot;
    const holding = new Set<string>(channels.map((row) => row.channelId));
    const returned = returnedChannels(known, rows, slot).filter(
      (id) => !holding.has(id),
    );
    return { wallet: { payer, balanceAtomic }, channels, returned };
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
