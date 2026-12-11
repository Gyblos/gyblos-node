import { ArrowUpRight } from 'lucide-react';
import type { ReactNode } from 'react';

import { getChannelTable } from '../lib/chain-channels';
import { channelRow, type ChannelState } from '../lib/chain-channels-shape';
import { sellerOwners } from '../lib/chain-txs-shape';
import { HELP_TEXT, type ExplorerNetwork } from '../lib/config';
import { DISPLAY, PAGING } from '../lib/constants';
import { getDiscovery } from '../lib/discovery-render';
import type { ZoneFormat } from '../lib/format';
import type { ExplorerQuery } from '../lib/paging';
import { githubByNode, namesByNode, sellerHref } from '../lib/seller-identity';
import { Chip, type ChipColor } from './board/chip';
import { Pager } from './pager';
import { SellerCell } from './seller-cell';
import {
  Addr,
  EmptyRow,
  moneyCell,
  numberCell,
  prefixedColumn,
  SectionTitle,
  Table,
  td,
  timeCell,
  Unavailable,
} from './ui';

const TITLE = 'Payment channels';
const HEAD = [
  { label: 'Opened' },
  prefixedColumn('Seller', 'seller'),
  { label: 'State' },
  { label: 'Deposit', right: true, group: 'USDC' },
  { label: 'Spent', right: true, group: 'USDC' },
  { label: 'Refund', right: true, group: 'USDC' },
  { label: 'Closed' },
  { label: 'Transaction' },
  { label: 'Channel' },
];
const STATE_COLORS: Record<ChannelState, ChipColor> = {
  open: 'blue',
  closing: 'soft',
  closed: 'neutral',
};
type Row = ReturnType<typeof channelRow>;
type Discovery = Awaited<ReturnType<typeof getDiscovery>>;

function Seller({
  row,
  discovery,
  query,
}: {
  row: Row;
  discovery: Discovery;
  query: ExplorerQuery;
}) {
  if (discovery.error)
    return (
      <span className="block ps-9 text-muted">Seller lookup unavailable</span>
    );
  if (row.seller)
    return (
      <SellerCell
        nodeId={row.seller.nodeId}
        github={githubByNode(discovery.network).get(row.seller.nodeId) ?? null}
        name={namesByNode(discovery.network).get(row.seller.nodeId)}
        href={sellerHref(row.seller.nodeId, query)}
      >
        <Addr value={row.seller.owner} />
      </SellerCell>
    );
  return (
    <span className="block ps-9 text-muted" title={row.payTo ?? undefined}>
      {row.payTo ? (
        <>
          Recipient <Addr value={row.payTo} />
        </>
      ) : (
        '—'
      )}
    </span>
  );
}

function ChannelLine({
  row,
  format,
  seller,
}: {
  row: Row;
  format: ZoneFormat;
  seller: ReactNode;
}) {
  const time = (at: number | null) => (
    <td className={timeCell} title={at === null ? undefined : format.zoned(at)}>
      {at === null ? '—' : format.minute(at)}
    </td>
  );
  return (
    <tr className="border-t border-line">
      {time(row.openedAt)}
      <td className={td}>{seller}</td>
      <td className={td}>
        <Chip color={STATE_COLORS[row.state]} mono={false}>
          {row.label}
        </Chip>
      </td>
      <td className={moneyCell}>{row.deposit}</td>
      <td className={numberCell}>{row.spent}</td>
      <td className={`${numberCell} text-muted`}>{row.refund}</td>
      {time(row.closedAt)}
      <td className={`${td} font-mono`}>
        {row.close ? (
          <a
            className="inline-flex items-center gap-1 hover:text-ink hover:underline underline-offset-2"
            href={row.close.href}
            title={`${row.close.label} on Solana Explorer`}
          >
            <span className="font-sans">{row.close.label}</span>
            {row.close.signature}
            <ArrowUpRight aria-hidden className="size-3" />
          </a>
        ) : (
          <span className="text-muted">—</span>
        )}
      </td>
      <td className={`${td} font-mono`}>
        <Addr value={row.channel} />
      </td>
    </tr>
  );
}

export async function BuyerChannels({
  address,
  query,
  network,
  format,
}: {
  address: string;
  query: ExplorerQuery;
  network: ExplorerNetwork;
  format: ZoneFormat;
}) {
  const [table, discovery] = await Promise.all([
    getChannelTable(query, address, network),
    getDiscovery(),
  ]);
  if (table.error)
    return <Unavailable title={TITLE} anchors={[PAGING.anchors.channels]} />;
  const owners = sellerOwners(discovery.sellers);
  return (
    <>
      <SectionTitle
        id={PAGING.anchors.channels}
        title={TITLE}
        help={HELP_TEXT.buyerChannels}
        meta="Opened by this address · Newest first · All time"
      />
      <Table
        minWidth={DISPLAY.txTable}
        head={HEAD}
        footer={<Pager label={TITLE} view={table.pager} />}
      >
        {table.channels.length ? null : (
          <EmptyRow columns={HEAD.length}>
            No Gyblos payment channels opened by this address.
          </EmptyRow>
        )}
        {table.channels.map((channel) => {
          const row = channelRow(channel, owners, network);
          return (
            <ChannelLine
              key={row.key}
              row={row}
              format={format}
              seller={<Seller row={row} discovery={discovery} query={query} />}
            />
          );
        })}
      </Table>
    </>
  );
}
