import type { CollectorChain } from './constants';
import {
  CHAIN_CHANNEL_LIST,
  type ChainChannelCloseKind,
  type ChainChannelState,
} from './stats-chain-channels-constants';
import { parseRecipient, recipientOwners } from './stats-chain-txs';

export interface ChainChannelQuery {
  payer: string;
  limit: number;
  page: number;
}
export interface ChainChannelRow {
  channel: string;
  payee: string | null;
  recipientsJson: string | null;
  openedAt: number | null;
  depositAtomic: string;
  spentAtomic: string;
  requested: number;
  closedAt: number | null;
  closeKind: ChainChannelCloseKind | null;
  closeSignature: string | null;
}
export interface ChainChannelReader {
  solana: CollectorChain;
  channels(query: ChainChannelQuery): Promise<{
    total: number;
    rows: ChainChannelRow[];
  }>;
}
export interface ChainChannel {
  channel: string;
  payee: string | null;
  recipients: string[];
  openedAt: number | null;
  state: ChainChannelState;
  depositAtomic: string;
  spentAtomic: string;
  refundAtomic: string | null;
  closedAt: number | null;
  closeKind: ChainChannelCloseKind | null;
  closeSignature: string | null;
}
export interface ChainChannelPage {
  network: string;
  programId: string;
  mint: string;
  payer: string;
  total: number;
  page: number;
  channels: ChainChannel[];
}

const PARAMS = CHAIN_CHANNEL_LIST.params;
const ORDER: readonly string[] = [PARAMS.PAYER, PARAMS.LIMIT, PARAMS.PAGE];
const LIMIT = /^[1-9]\d{0,2}$/;
const PAGE = /^[1-9]\d{0,5}$/;

function limitOf(value: string | null): number | undefined {
  if (value === null) return CHAIN_CHANNEL_LIST.defaultLimit;
  const limit = LIMIT.test(value) ? Number(value) : 0;
  return limit <= CHAIN_CHANNEL_LIST.maxLimit &&
    limit !== CHAIN_CHANNEL_LIST.defaultLimit &&
    limit > 0
    ? limit
    : undefined;
}

export function parseChainChannelQuery(
  params: URLSearchParams,
): ChainChannelQuery | undefined {
  const keys = [...params.keys()];
  const canonical = ORDER.filter((key) => keys.includes(key));
  if (
    keys.length !== canonical.length ||
    keys.some((key, index) => key !== canonical[index])
  )
    return undefined;
  const payer = parseRecipient(params.get(PARAMS.PAYER));
  const limit = limitOf(params.get(PARAMS.LIMIT));
  const page = params.get(PARAMS.PAGE);
  if (!payer || limit === undefined || (page !== null && !PAGE.test(page)))
    return undefined;
  return { payer, limit, page: page === null ? 1 : Number(page) };
}

function stateOf(row: ChainChannelRow): ChainChannelState {
  if (row.closeSignature) return CHAIN_CHANNEL_LIST.states.CLOSED;
  return row.requested
    ? CHAIN_CHANNEL_LIST.states.CLOSING
    : CHAIN_CHANNEL_LIST.states.OPEN;
}

function channelOf(row: ChainChannelRow): ChainChannel {
  const state = stateOf(row);
  const unspent = BigInt(row.depositAtomic) - BigInt(row.spentAtomic);
  return {
    channel: row.channel,
    payee: row.payee,
    recipients: recipientOwners(row.recipientsJson),
    openedAt: row.openedAt,
    state,
    depositAtomic: row.depositAtomic,
    spentAtomic: row.spentAtomic,
    refundAtomic:
      state === CHAIN_CHANNEL_LIST.states.CLOSED
        ? String(unspent > 0n ? unspent : 0n)
        : null,
    closedAt: row.closedAt,
    closeKind: row.closeKind,
    closeSignature: row.closeSignature,
  };
}

export async function chainChannelList(
  reader: ChainChannelReader,
  query: ChainChannelQuery,
): Promise<ChainChannelPage> {
  const { total, rows } = await reader.channels(query);
  return {
    network: reader.solana.caip2,
    programId: reader.solana.channelProgram,
    mint: reader.solana.usdc,
    payer: query.payer,
    total,
    page: query.page,
    channels: rows.map(channelOf),
  };
}
