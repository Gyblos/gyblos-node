import type { getChannelTable } from '../lib/chain-channels';
import { channelRow, type ChannelRow } from '../lib/chain-channels-shape';
import { channelHref, type ExplorerNetwork } from '../lib/config';
import { PAGING } from '../lib/constants';
import { short } from '../lib/format';
import { sellerHref } from '../lib/seller-identity';
import { cx } from './board/cx';
import { Icon } from './board/icon';
import { DataTable, type Column, type EntryRow } from './data-table';
import { ChannelIcon, ExternalIcon } from './icons';
import { MarkTile } from './mark-tile';
import { Pager } from './pager';
import { SellerCell } from './seller-cell';
import { Amount, dateText, type TxContext } from './transactions';
import { Addr, CODE, NONE, Section, Unavailable } from './ui';

const COLUMNS: readonly Column[] = [
  { label: 'Channel' },
  { label: 'Seller' },
  { label: 'State' },
  { label: 'Deposit', right: true },
  { label: 'Spent', right: true },
  { label: 'Back to buyer', right: true },
  { label: 'Closing transaction', right: true, wide: true },
  { label: 'Opened', right: true },
];

function ChannelSeller({
  row,
  context,
}: {
  row: ChannelRow;
  context: TxContext;
}) {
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

function CloseLink({ close }: { close: ChannelRow['close'] }) {
  if (!close) return NONE;
  return (
    <a
      href={close.href}
      title={`${close.label} on Solana Explorer`}
      className={cx(
        CODE,
        'inline-flex items-center gap-1 underline-offset-3 hover:underline',
      )}
    >
      {close.signature}
      <Icon icon={ExternalIcon} className="size-3" />
    </a>
  );
}

function entry(row: ChannelRow, context: TxContext): EntryRow {
  const opened = dateText(context.format, row.openedAt);
  return {
    key: row.key,
    href: channelHref(row.channel),
    cells: [
      <Addr
        key="channel"
        value={row.channel}
        href={channelHref(row.channel)}
      />,
      <ChannelSeller key="seller" row={row} context={context} />,
      <span key="state" className="text-muted">
        {row.label}
      </span>,
      <Amount key="deposit" value={row.deposit} />,
      <Amount key="spent" value={row.spent} />,
      <Amount key="refund" value={row.refund} />,
      <CloseLink key="close" close={row.close} />,
      <span
        key="opened"
        className="text-dim"
        title={
          row.openedAt === null ? undefined : context.format.zoned(row.openedAt)
        }
      >
        {opened}
      </span>,
    ],
    item: {
      mark: <MarkTile icon={ChannelIcon} />,
      title: <span className="font-mono text-xs">{short(row.channel)}</span>,
      detail: `${row.label}, opened ${opened}`,
      value: <Amount value={row.spent} />,
      note: (
        <>
          of <Amount value={row.deposit} />
        </>
      ),
    },
  };
}

export function BuyerChannels({
  table,
  context,
  network,
}: {
  table: Awaited<ReturnType<typeof getChannelTable>>;
  context: TxContext;
  network: ExplorerNetwork;
}) {
  const title = 'Channels as a buyer';
  if (!table.error && !table.channels.length) return null;
  return (
    <Section id={PAGING.anchors.channels} title={title}>
      {table.error ? (
        <Unavailable />
      ) : (
        <>
          <DataTable
            label={title}
            columns={COLUMNS}
            rows={table.channels.map((channel) =>
              entry(channelRow(channel, context.owners, network), context),
            )}
          />
          <Pager label={title} view={table.pager} />
        </>
      )}
    </Section>
  );
}
