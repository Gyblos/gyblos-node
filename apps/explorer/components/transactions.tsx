import {
  ArrowDownToLine,
  CirclePlus,
  FileCheck2,
  Hourglass,
  LockKeyhole,
  Receipt,
  Undo2,
  Wallet,
  type LucideIcon,
} from 'lucide-react';

import type { getTransactionTable } from '../lib/chain-txs';
import {
  sellerOwners,
  txAmountText,
  txRow,
  type ChainTx,
  type ChainTxKind,
  type TxRow,
} from '../lib/chain-txs-shape';
import { dayText } from '../lib/chart-points';
import { channelHref } from '../lib/config';
import { ALL_TIME } from '../lib/constants';
import type { DiscoverySnapshot } from '../lib/discovery';
import { short, type ZoneFormat } from '../lib/format';
import type { ExplorerQuery } from '../lib/paging';
import { githubByNode, namesByNode, sellerHref } from '../lib/seller-identity';
import { cx } from './board/cx';
import { TextLink } from './board/text-link';
import {
  DataTable,
  type Column,
  type EntryRow,
  type TableRow,
} from './data-table';
import { MarkTile, type MarkTone } from './mark-tile';
import { Pager } from './pager';
import { SellerCell, sellerLabel } from './seller-cell';
import { Addr, CODE, EmptyPanel, NONE, Unavailable } from './ui';

const KINDS: Record<ChainTxKind, { icon: LucideIcon; tone: MarkTone }> = {
  open: { icon: ArrowDownToLine, tone: 'deposit' },
  top_up: { icon: CirclePlus, tone: 'deposit' },
  settle: { icon: Receipt, tone: 'neutral' },
  settle_and_seal: { icon: FileCheck2, tone: 'neutral' },
  request_close: { icon: Hourglass, tone: 'neutral' },
  seal: { icon: LockKeyhole, tone: 'neutral' },
  distribute: { icon: Wallet, tone: 'payout' },
  reclaim: { icon: Undo2, tone: 'neutral' },
};
const ICON_INK: Record<MarkTone, string> = {
  neutral: 'text-dim',
  deposit: 'text-signal-ink',
  payout: 'text-money',
};
const TIME_START = 11;

export function KindTile({
  kind,
  size,
}: {
  kind: ChainTxKind;
  size?: 'sm' | 'lg';
}) {
  const { icon: Icon, tone } = KINDS[kind];
  return (
    <MarkTile
      icon={<Icon aria-hidden />}
      tone={tone}
      {...(size ? { size } : {})}
    />
  );
}

export function KindLabel({
  row,
}: {
  row: Pick<TxRow, 'kind' | 'label' | 'detail'>;
}) {
  const { icon: Icon, tone } = KINDS[row.kind];
  return (
    <span
      className="inline-flex items-center gap-2 align-top"
      title={row.detail.join(', ') || undefined}
    >
      <Icon
        aria-hidden
        className={cx('size-[15px] shrink-0', ICON_INK[tone])}
      />
      {row.label}
      {row.detail.length ? (
        <span className="sr-only">, {row.detail.join(', ')}</span>
      ) : null}
    </span>
  );
}

export function Amount({
  value,
  money = false,
}: {
  value: bigint | null;
  money?: boolean;
}) {
  if (value === null) return NONE;
  if (value === 0n) return <span className="text-dim">$0</span>;
  return (
    <span className={money ? 'text-money' : undefined}>
      {txAmountText(value)}
    </span>
  );
}

export const timeText = (format: ZoneFormat, at: number | null) =>
  at ? format.minute(at).slice(TIME_START) : '–';
export const dateText = (format: ZoneFormat, at: number | null) =>
  at ? dayText(format.day(at)) : '–';

export function PriceSince({
  since,
  format,
}: {
  since: { at: number; exact: boolean } | null;
  format: ZoneFormat;
}) {
  if (!since) return NONE;
  return (
    <span className="text-dim">
      {dateText(format, since.at)}
      {since.exact ? '' : ' or before'}
    </span>
  );
}

export interface TxContext {
  owners: ReturnType<typeof sellerOwners>;
  accounts: ReturnType<typeof githubByNode>;
  names: ReturnType<typeof namesByNode>;
  treasury: string;
  format: ZoneFormat;
  query?: ExplorerQuery;
}

export const txContext = (
  snapshot: DiscoverySnapshot,
  treasury: string,
  format: ZoneFormat,
  query?: ExplorerQuery,
): TxContext => ({
  owners: sellerOwners(snapshot.sellers),
  accounts: githubByNode(snapshot.network),
  names: namesByNode(snapshot.network),
  treasury,
  format,
  ...(query ? { query } : {}),
});

export function TxSeller({ row, context }: { row: TxRow; context: TxContext }) {
  if (row.shared) return <span className="text-dim">Several channels</span>;
  if (!row.seller) return <Addr value={row.payTo} />;
  const { nodeId } = row.seller;
  return (
    <SellerCell
      nodeId={nodeId}
      github={context.accounts.get(nodeId) ?? null}
      name={context.names.get(nodeId) ?? null}
      href={sellerHref(nodeId, context.query)}
    />
  );
}

const SELLER_COLUMN: Column = { label: 'Seller' };
export const txColumns = (seller: boolean): Column[] => [
  { label: 'Type' },
  ...(seller ? [SELLER_COLUMN] : []),
  { label: 'Channel' },
  { label: 'Transaction', wide: true },
  { label: 'Amount', right: true },
  { label: 'Fees', right: true },
  { label: 'Back to buyer', right: true },
  { label: 'Time', right: true },
];

const sellerText = (row: TxRow, context: TxContext) => {
  if (row.shared) return 'Several channels';
  const nodeId = row.seller?.nodeId;
  return nodeId
    ? sellerLabel(nodeId, context.accounts.get(nodeId) ?? null)
    : short(row.payTo);
};

function entry(tx: ChainTx, context: TxContext, seller: boolean): EntryRow {
  const row = txRow(tx, context.owners, context.treasury);
  const time = timeText(context.format, row.at);
  return {
    key: row.key,
    href: row.href,
    cells: [
      <KindLabel key="type" row={row} />,
      ...(seller
        ? [<TxSeller key="seller" row={row} context={context} />]
        : []),
      <Addr
        key="channel"
        value={row.channel}
        href={channelHref(row.channel)}
      />,
      <TextLink key="tx" href={row.href} title={tx.signature} className={CODE}>
        {row.signature}
      </TextLink>,
      <Amount key="amount" value={row.amount} money={row.money} />,
      <OptionalAmount key="fees" value={row.fees} />,
      <OptionalAmount key="back" value={row.back} />,
      <span
        key="time"
        className="text-dim"
        title={context.format.zoned(row.at)}
      >
        {time}
      </span>,
    ],
    item: {
      mark: <KindTile kind={row.kind} />,
      title: row.label,
      detail: (
        <span className="font-mono">
          {seller ? sellerText(row, context) : short(row.channel)}
        </span>
      ),
      value: <Amount value={row.amount} money={row.money} />,
      note: time,
    },
  };
}

function OptionalAmount({ value }: { value: bigint | null }) {
  return value === null ? null : <Amount value={value} />;
}

export function txRows(
  transactions: readonly ChainTx[],
  context: TxContext,
  seller = true,
): TableRow[] {
  let shown = '';
  return transactions.flatMap((tx) => {
    const day = dateText(context.format, tx.blockTime);
    const row = entry(tx, context, seller);
    if (day === shown) return [row];
    shown = day;
    return [{ key: `day-${day}`, day }, row];
  });
}

function emptyText(query?: ExplorerQuery) {
  if (query?.before) return 'No older transactions.';
  if (query && query.days !== ALL_TIME) return 'No transactions in this range.';
  return query?.type ? 'No transactions of this type.' : 'No transactions yet.';
}

export function TransactionList({
  table,
  context,
  seller = true,
}: {
  table: Awaited<ReturnType<typeof getTransactionTable>>;
  context: TxContext;
  seller?: boolean;
}) {
  if (table.error) return <Unavailable />;
  if (!table.transactions.length)
    return <EmptyPanel>{emptyText(context.query)}</EmptyPanel>;
  return (
    <>
      <DataTable
        label="Transactions"
        columns={txColumns(seller)}
        rows={txRows(table.transactions, context, seller)}
      />
      <Pager label="Transactions" view={table.pager} />
    </>
  );
}
