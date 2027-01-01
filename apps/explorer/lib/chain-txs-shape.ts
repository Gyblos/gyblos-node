import {
  CHAIN_TXS,
  DISPLAY,
  PAGES,
  TX_TEXT,
  UNITS,
  type TxType,
} from './constants';
import { short, usdc } from './format';
import {
  flag,
  integerText,
  list,
  nullable,
  num,
  record,
  SourceShapeError,
  text,
  timestamp,
} from './validate';

export const CHAIN_TX_KINDS = [
  'open',
  'settle',
  'top_up',
  'settle_and_seal',
  'request_close',
  'seal',
  'distribute',
  'reclaim',
] as const;
export type ChainTxKind = (typeof CHAIN_TX_KINDS)[number];
export const CHAIN_TX_LABELS: Record<ChainTxKind, string> = {
  open: 'Deposit',
  top_up: 'Top-up',
  settle: 'Settled',
  settle_and_seal: 'Settled',
  request_close: 'Close requested',
  seal: 'Closed',
  distribute: 'Paid out',
  reclaim: 'Rent returned',
};

export const TX_TYPE_LABELS: Record<TxType, string> = {
  deposit: CHAIN_TX_LABELS.open,
  settled: CHAIN_TX_LABELS.settle,
  payout: CHAIN_TX_LABELS.distribute,
  reclaim: CHAIN_TX_LABELS.reclaim,
};

export interface ChainTx {
  signature: string;
  instructionIndex: number;
  slot: number;
  blockTime: number | null;
  kind: ChainTxKind;
  channel: string;
  recipients: string[];
  amount: bigint | null;
  split: PayoutSplit | null;
  batched: boolean;
}
export interface PayoutSplit {
  paidOut: bigint;
  gyblosFees: bigint;
  programTreasury: bigint;
  refunded: bigint;
  channels: number;
  unclassified: bigint;
}
type SplitPart = Exclude<keyof PayoutSplit, 'channels'>;
const MAIN_PART: Partial<Record<ChainTxKind, SplitPart>> = {
  distribute: 'paidOut',
  reclaim: 'refunded',
};
const PAYING = new Set(Object.keys(MAIN_PART));
export interface ChainTxPage {
  programId: string;
  treasury: string;
  transactions: ChainTx[];
  next: string | null;
  error: string | null;
}

const CURSOR =
  /^(0|[1-9]\d{0,14})-[1-9A-HJ-NP-Za-km-z]{32,88}-(0|[1-9]\d{0,2})$/;

export function txCursor(value: unknown): string | null {
  return typeof value === 'string' && CURSOR.test(value) ? value : null;
}

export const operationId = (
  tx: Pick<ChainTx, 'slot' | 'signature' | 'instructionIndex'>,
) => `${tx.slot}-${tx.signature}-${tx.instructionIndex}`;

export const operationHref = (tx: ChainTx) =>
  `${PAGES.transactions}/${operationId(tx)}`;

export function operationBefore(id: string): string | null {
  if (!txCursor(id)) return null;
  const [slot, signature, position] = id.split('-');
  return txCursor(`${slot}-${signature}-${Number(position) + 1}`);
}

function kind(value: unknown): ChainTxKind {
  const read = text(value, 'tx.kind');
  const known = CHAIN_TX_KINDS.find((candidate) => candidate === read);
  if (!known) throw new SourceShapeError('tx.kind');
  return known;
}

function payoutSplit(value: unknown): PayoutSplit {
  const source = record(value, 'tx.split');
  const part = (key: SplitPart) =>
    BigInt(integerText(source[key], `tx.split.${key}`));
  return {
    paidOut: part('paidOut'),
    gyblosFees: part('gyblosFees'),
    programTreasury: part('programTreasury'),
    refunded: part('refunded'),
    channels: num(source.channels, 'tx.split.channels'),
    unclassified: part('unclassified'),
  };
}

function transaction(value: unknown): ChainTx {
  const source = record(value, 'tx');
  const kindRead = kind(source.kind);
  const legacyPayout = PAYING.has(kindRead) && !('split' in source);
  return {
    signature: text(source.signature, 'tx.signature'),
    instructionIndex: num(source.instructionIndex, 'tx.instructionIndex'),
    slot: num(source.slot, 'tx.slot'),
    blockTime: nullable(source.blockTime, (present) =>
      timestamp(present, 'tx.blockTime'),
    ),
    kind: kindRead,
    channel: text(source.channel, 'tx.channel'),
    recipients: list(source.recipients, 'tx.recipients').map((owner) =>
      text(owner, 'tx.recipient'),
    ),
    amount: legacyPayout
      ? null
      : nullable(source.amountAtomic, (present) =>
          BigInt(integerText(present, 'tx.amountAtomic')),
        ),
    split: nullable(source.split, payoutSplit),
    batched:
      source.batched === undefined ? false : flag(source.batched, 'tx.batched'),
  };
}

export function parseChainTxs(value: unknown): Omit<ChainTxPage, 'error'> {
  const body = record(value, 'txs');
  return {
    programId: text(body.programId, 'txs.programId'),
    treasury: text(body.treasury, 'txs.treasury'),
    transactions: list(body.transactions, 'txs.transactions').map(transaction),
    next: nullable(body.next, (present) => {
      const cursor = txCursor(present);
      if (!cursor) throw new SourceShapeError('txs.next');
      return cursor;
    }),
  };
}

export interface TxFilters {
  recipient?: string | null;
  channel?: string | null;
  kind?: TxType | null;
  start?: number | null;
}
export interface TxRead extends TxFilters {
  before?: string | null;
  limit?: number;
}

export function chainTxsQuery({
  before,
  limit = CHAIN_TXS.pageRows,
  recipient,
  channel,
  kind,
  start,
}: TxRead) {
  const params = new URLSearchParams();
  if (before) params.set(CHAIN_TXS.param, before);
  params.set(CHAIN_TXS.limitParam, String(limit));
  if (recipient) params.set(CHAIN_TXS.recipientParam, recipient);
  if (channel) params.set(CHAIN_TXS.channelParam, channel);
  if (kind) params.set(CHAIN_TXS.kindParam, kind);
  if (start) params.set(CHAIN_TXS.startParam, String(start));
  return params.toString();
}

export const chainTxsUrl = (collector: string, read: TxRead = {}) =>
  `${collector}/stats/chain/txs?${chainTxsQuery(read)}`;

export interface ListedOwner {
  nodeId: string;
  owner: string;
}

export function sellerOwners(sellers: ListedOwner[]) {
  const nodes = new Map<string, Set<string>>();
  for (const seller of sellers)
    nodes.set(
      seller.owner,
      (nodes.get(seller.owner) ?? new Set()).add(seller.nodeId),
    );
  return new Map(
    [...nodes].flatMap(([owner, ids]) =>
      ids.size === 1 ? [[owner, { nodeId: [...ids][0]!, owner }] as const] : [],
    ),
  );
}

function splitTotals(tx: ChainTx) {
  const { split } = tx;
  if (!split || tx.batched || MAIN_PART[tx.kind] !== 'paidOut')
    return { fees: null, back: null };
  return {
    fees: split.gyblosFees + split.programTreasury,
    back: split.refunded,
  };
}

function splitNotes(tx: ChainTx): string[] {
  if (tx.batched) return [TX_TEXT.batched];
  const closing = tx.kind === 'settle_and_seal' ? [TX_TEXT.closes] : [];
  if (!tx.split) return closing;
  const notes =
    tx.split.channels > 1
      ? [...closing, `total of ${tx.split.channels} channels`]
      : closing;
  if (MAIN_PART[tx.kind] !== 'paidOut' && tx.split.paidOut)
    notes.push(`to sellers ${usdc(tx.split.paidOut)}`);
  return tx.split.unclassified
    ? [...notes, `unclassified ${usdc(tx.split.unclassified)}`]
    : notes;
}

export const txAmountText = (atomic: bigint) =>
  atomic === 0n ? '$0' : usdc(atomic);

export const sharedAmount = (tx: ChainTx) => (tx.split?.channels ?? 1) > 1;

export function txRow(
  tx: ChainTx,
  owners: ReadonlyMap<string, ListedOwner>,
  treasury: string,
) {
  const payTo = tx.recipients[0] ?? null;
  const shared = sharedAmount(tx);
  return {
    key: `${tx.signature}:${tx.instructionIndex}`,
    at: tx.blockTime,
    kind: tx.kind,
    label: CHAIN_TX_LABELS[tx.kind],
    channel: tx.channel,
    payTo,
    seller:
      payTo && payTo !== treasury && !shared
        ? (owners.get(payTo) ?? null)
        : null,
    amount: tx.amount,
    money: Boolean(tx.amount) && tx.kind === 'distribute' && !shared,
    ...splitTotals(tx),
    detail: splitNotes(tx),
    shared,
    signature: short(
      tx.signature,
      DISPLAY.signatureEdge,
      DISPLAY.signatureEdge,
    ),
    href: operationHref(tx),
  };
}
export type TxRow = ReturnType<typeof txRow>;

export function txTitle({
  kind,
  amount,
  label,
}: Pick<TxRow, 'kind' | 'amount' | 'label'>) {
  if (kind === 'reclaim') return 'Channel rent returned';
  if (amount === null) return label;
  if (kind === 'open' || kind === 'top_up')
    return `${txAmountText(amount)} deposited`;
  if (kind === 'distribute')
    return amount
      ? `${txAmountText(amount)} paid out`
      : 'All back to the buyer';
  if (kind === 'settle' || kind === 'settle_and_seal')
    return amount
      ? `${txAmountText(amount)} settled`
      : 'Closed without spending';
  return label;
}

const SPLIT_PARTS = [
  { part: 'paidOut', label: 'Seller', tone: 'money' },
  { part: 'gyblosFees', label: 'Gyblos fee', tone: 'chart' },
  { part: 'programTreasury', label: 'Program fee', tone: 'dim' },
  { part: 'refunded', label: 'Back to buyer', tone: 'edge' },
] as const;

const ratio = (part: bigint, whole: bigint) =>
  whole && part
    ? Math.max(1, Number((part * BigInt(UNITS.ratioScale)) / whole)) /
      UNITS.ratioScale
    : 0;

export function depositSplit({
  kind,
  split,
  batched,
}: Pick<ChainTx, 'kind' | 'split' | 'batched'>) {
  if (
    kind !== 'distribute' ||
    !split ||
    batched ||
    split.channels > 1 ||
    split.unclassified
  )
    return null;
  const deposited = SPLIT_PARTS.reduce(
    (sum, { part }) => sum + split[part],
    0n,
  );
  if (!deposited) return null;
  const spent = deposited - split.refunded;
  return {
    deposited,
    spent,
    parts: SPLIT_PARTS.map(({ part, ...rest }) => ({
      ...rest,
      value: split[part],
      share: ratio(split[part], part === 'refunded' ? deposited : spent),
    })),
  };
}
export type DepositSplit = NonNullable<ReturnType<typeof depositSplit>>;
