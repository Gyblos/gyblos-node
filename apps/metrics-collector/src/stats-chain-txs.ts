import { base58Decode, base58Encode } from './chain/base58';
import {
  CHAIN_LAYOUT,
  CHAIN_TX_PAGE,
  type ChainInstructionKind,
  type CollectorChain,
} from './constants';
import {
  CHAIN_TX_KIND_GROUPS,
  CHAIN_TX_PARAMS as PARAMS,
  type ChainTxKindGroup,
} from './stats-chain-txs-constants';
import { hourInstant } from './windows';

export interface ChainTxCursor {
  slot: number;
  signature: string;
  instructionIndex: number;
}
export interface ChainTxRow extends ChainTxCursor {
  blockTime: number | null;
  kind: ChainInstructionKind;
  channel: string;
  payee: string | null;
  recipientsJson: string | null;
  amountAtomic: string | null;
  splitPaidOut: string | null;
  splitGyblosFees: string | null;
  splitProgramTreasury: string | null;
  splitRefunded: string | null;
  splitChannels: number | null;
  splitUnclassified: string | null;
  batched: number;
}
type SplitColumns =
  | 'splitPaidOut'
  | 'splitGyblosFees'
  | 'splitProgramTreasury'
  | 'splitRefunded'
  | 'splitChannels'
  | 'splitUnclassified';
export interface PayoutSplit {
  paidOut: string;
  gyblosFees: string;
  programTreasury: string;
  refunded: string;
  channels: number;
  unclassified: string;
}
export interface NumberedChainTxPage {
  page: number;
  total: number;
  rows: ChainTxRow[];
}

export interface ChainTxFilters {
  recipient: string | null;
  channel: string | null;
  kind: ChainTxKindGroup | null;
  start: number | null;
}

export interface ChainTxReader {
  solana: CollectorChain;
  numberedTransactions(
    query: ChainTxQuery,
    page: number,
  ): Promise<NumberedChainTxPage>;
  transactions(
    page: ChainTxFilters & { before: ChainTxCursor | null; rows: number },
  ): Promise<ChainTxRow[]>;
}
export type ChainTx = Omit<
  ChainTxRow,
  'recipientsJson' | 'batched' | SplitColumns
> & {
  recipients: string[];
  split: PayoutSplit | null;
  batched: boolean;
};
export interface ChainTxPage {
  network: string;
  programId: string;
  mint: string;
  treasury: string;
  transactions: ChainTx[];
  next: string | null;
  total?: number;
  page?: number;
}
export interface ChainTxQuery extends ChainTxFilters {
  page?: number;
  before: ChainTxCursor | null;
  limit: number;
}

const CURSOR =
  /^(0|[1-9]\d{0,14})-([1-9A-HJ-NP-Za-km-z]{32,88})-(0|[1-9]\d{0,2})$/;
const LIMIT = /^[1-9]\d{0,2}$/;
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const PARAM_ORDER: readonly string[] = [
  PARAMS.BEFORE,
  PARAMS.LIMIT,
  PARAMS.RECIPIENT,
  PARAMS.CHANNEL,
  PARAMS.KIND,
  PARAMS.START,
  PARAMS.PAGE,
];

export const cursorOf = (row: ChainTxCursor) =>
  `${row.slot}-${row.signature}-${row.instructionIndex}`;

function parseCursor(value: string): ChainTxCursor | undefined {
  const match = CURSOR.exec(value);
  if (!match) return undefined;
  return {
    slot: Number(match[1]),
    signature: match[2]!,
    instructionIndex: Number(match[3]),
  };
}
function parseLimit(value: string | null): number | undefined {
  if (value === null) return CHAIN_TX_PAGE.defaultLimit;
  if (!LIMIT.test(value)) return undefined;
  const limit = Number(value);
  return limit <= CHAIN_TX_PAGE.maxLimit && limit !== CHAIN_TX_PAGE.defaultLimit
    ? limit
    : undefined;
}

export function parseRecipient(
  value: string | null,
): string | null | undefined {
  if (value === null) return null;
  if (!ADDRESS.test(value)) return undefined;
  const bytes = base58Decode(value);
  return bytes.length === CHAIN_LAYOUT.pubkeyBytes &&
    base58Encode(bytes) === value
    ? value
    : undefined;
}

const isKindGroup = (value: string): value is ChainTxKindGroup =>
  Object.hasOwn(CHAIN_TX_KIND_GROUPS, value);

function parseFilters(params: URLSearchParams): ChainTxFilters | undefined {
  const recipient = parseRecipient(params.get(PARAMS.RECIPIENT));
  const channel = parseRecipient(params.get(PARAMS.CHANNEL));
  const kind = params.get(PARAMS.KIND);
  const text = params.get(PARAMS.START);
  const start = text === null ? null : hourInstant(text);
  if (recipient === undefined || channel === undefined || start === undefined)
    return undefined;
  if (kind === null) return { recipient, channel, kind, start };
  return isKindGroup(kind) ? { recipient, channel, kind, start } : undefined;
}

export function parseChainTxQuery(
  params: URLSearchParams,
): ChainTxQuery | undefined {
  const keys = [...params.keys()];
  const canonical = PARAM_ORDER.filter((key) => keys.includes(key));
  if (
    keys.length !== canonical.length ||
    keys.some((key, index) => key !== canonical[index])
  )
    return undefined;
  const limit = parseLimit(params.get(PARAMS.LIMIT));
  const text = params.get(PARAMS.BEFORE);
  const before = text === null ? null : parseCursor(text);
  const filters = parseFilters(params);
  if (limit === undefined || before === undefined || !filters) return undefined;
  const page = params.get(PARAMS.PAGE);
  if (page === null) return { before, limit, ...filters };
  if (before || !/^[1-9]\d{0,5}$/.test(page)) return undefined;
  return { before, limit, ...filters, page: Number(page) };
}

export function recipientOwners(json: string | null): string[] {
  if (!json) return [];
  try {
    const value: unknown = JSON.parse(json);
    if (!Array.isArray(value)) return [];
    return value.flatMap((entry: unknown) => {
      const owner: unknown =
        entry && typeof entry === 'object'
          ? Reflect.get(entry, 'owner')
          : undefined;
      return typeof owner === 'string' ? [owner] : [];
    });
  } catch {
    return [];
  }
}

function payoutSplit(row: ChainTxRow): PayoutSplit | null {
  if (
    row.splitPaidOut === null ||
    row.splitGyblosFees === null ||
    row.splitProgramTreasury === null ||
    row.splitRefunded === null ||
    row.splitChannels === null ||
    row.splitUnclassified === null
  )
    return null;
  return {
    paidOut: row.splitPaidOut,
    gyblosFees: row.splitGyblosFees,
    programTreasury: row.splitProgramTreasury,
    refunded: row.splitRefunded,
    channels: row.splitChannels,
    unclassified: row.splitUnclassified,
  };
}

function chainTx(row: ChainTxRow): ChainTx {
  return {
    signature: row.signature,
    instructionIndex: row.instructionIndex,
    slot: row.slot,
    blockTime: row.blockTime,
    kind: row.kind,
    channel: row.channel,
    payee: row.payee,
    recipients: recipientOwners(row.recipientsJson),
    amountAtomic: row.amountAtomic,
    split: payoutSplit(row),
    batched: row.batched === 1,
  };
}

export async function chainTransactions(
  reader: ChainTxReader,
  query: ChainTxQuery,
): Promise<ChainTxPage> {
  const numbered =
    query.page === undefined
      ? undefined
      : await reader.numberedTransactions(query, query.page);
  const rows =
    numbered?.rows ??
    (await reader.transactions({
      before: query.before,
      rows: query.limit + 1,
      recipient: query.recipient,
      channel: query.channel,
      kind: query.kind,
      start: query.start,
    }));
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return {
    network: reader.solana.caip2,
    programId: reader.solana.channelProgram,
    mint: reader.solana.usdc,
    treasury: reader.solana.feeTreasury,
    ...(numbered && { total: numbered.total, page: numbered.page }),
    transactions: page.map(chainTx),
    next: rows.length > query.limit && last ? cursorOf(last) : null,
  };
}
