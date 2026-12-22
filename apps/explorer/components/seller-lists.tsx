import { Wallet } from 'lucide-react';

import { sellerOwners } from '../lib/chain-txs-shape';
import { periodText } from '../lib/chart-points';
import { addressHref } from '../lib/config';
import { HOME, INDEX_LIMIT_NOTE, PAGING } from '../lib/constants';
import type { DiscoverySnapshot } from '../lib/discovery';
import { noReceivedText } from '../lib/empty-text';
import { short } from '../lib/format';
import { notOnline } from '../lib/network-status';
import { tablePager, type ExplorerQuery } from '../lib/paging';
import { readReceived, receivedFigure } from '../lib/received';
import { requestTimeZone } from '../lib/request-time-zone';
import {
  githubByNode,
  notOnlineMeta,
  sellerDisplayName,
  sellerHref,
} from '../lib/seller-identity';
import { SELLER_STATUS_LABELS } from '../lib/seller-profile';
import { onlineView } from './activity';
import { readPeriod } from './activity-report';
import { Flow } from './board/animated-number';
import { BarChart, BarChartCard } from './board/bar-chart-card';
import { RankList, type RankRow } from './board/rank-list';
import { DataTable, type Column } from './data-table';
import { MarkTile } from './mark-tile';
import { pagedRows, Pager } from './pager';
import { Robot } from './robot';
import { SellerCell, sellerLabel } from './seller-cell';
import { dateText } from './transactions';
import { EmptyPanel, Section, Unavailable } from './ui';

const CHART_HEIGHT = 122;

export async function SellersOnlineChart({ query }: { query: ExplorerQuery }) {
  const [view, { window, slots }] = await Promise.all([
    onlineView(query),
    readPeriod(query.days),
  ]);
  const period = periodText(window.unit, slots);
  return (
    <BarChartCard note={period}>
      <BarChart
        label={`Sellers online. ${period}`}
        points={view.points}
        series={view.series}
        kind={view.kind}
        height={CHART_HEIGHT}
        {...(view.empty ? { empty: view.empty } : {})}
      />
    </BarChartCard>
  );
}

export async function PaidToSellers({
  snapshot,
  query,
}: {
  snapshot: DiscoverySnapshot;
  query: ExplorerQuery;
}) {
  const received = await readReceived(query.days);
  if (received.error) return <Unavailable />;
  const owners = sellerOwners(snapshot.sellers);
  const accounts = githubByNode(snapshot.network);
  const rows = [...received.totals]
    .filter(([, total]) => total > 0n)
    .sort((left, right) => (left[1] < right[1] ? 1 : -1))
    .slice(0, HOME.rows)
    .map(([owner, total]): RankRow => {
      const nodeId = owners.get(owner)?.nodeId;
      return {
        key: owner,
        href: nodeId ? sellerHref(nodeId, query) : addressHref(owner),
        mark: nodeId ? (
          <Robot nodeId={nodeId} />
        ) : (
          <MarkTile icon={<Wallet aria-hidden />} tone="payout" />
        ),
        title: nodeId
          ? sellerLabel(nodeId, accounts.get(nodeId) ?? null)
          : short(owner),
        code: true,
        bars: [{ value: Number(total), tone: 'money' }],
        value: (
          <span className="text-money">
            <Flow figure={receivedFigure(received, owner)} />
          </span>
        ),
      };
    });
  if (!rows.length)
    return <EmptyPanel>{noReceivedText(received.exact)}</EmptyPanel>;
  return <RankList rows={rows} />;
}

const COLUMNS: readonly Column[] = [
  { label: 'Seller' },
  { label: 'State' },
  { label: 'Last seen', right: true, sort: 'lastSeen' },
  { label: 'First seen', right: true, sort: 'firstSeen' },
];

export async function NotOnline({
  snapshot,
  query,
}: {
  snapshot: DiscoverySnapshot;
  query: ExplorerQuery;
}) {
  const { network, networkDatedAt } = snapshot;
  if (!network)
    return (
      <Section id={PAGING.anchors.offline} title="Not online">
        <Unavailable />
      </Section>
    );
  const { format } = await requestTimeZone();
  const dated = networkDatedAt ? `, as of ${format.zoned(networkDatedAt)}` : '';
  const nodes = notOnline(network).filter(
    (node) => !query.verified || node.github,
  );
  const page = pagedRows(query, 'offline', nodes, true, {
    lastSeen: (node) => node.lastSeenAt,
    firstSeen: (node) => node.firstSeenAt,
  });
  if (!nodes.length) return null;
  return (
    <Section
      id={PAGING.anchors.offline}
      title="Not online"
      note={
        notOnlineMeta(network, query.verified ? nodes.length : null) + dated
      }
    >
      <DataTable
        label="Sellers not online"
        columns={COLUMNS}
        sorting={{ query, table: 'offline' }}
        rows={page.rows.map((node) => {
          const href = sellerHref(node.nodeId, query);
          const lastSeen = dateText(format, node.lastSeenAt);
          const state = SELLER_STATUS_LABELS[node.state];
          return {
            key: node.nodeId,
            href,
            cells: [
              <SellerCell
                key="seller"
                nodeId={node.nodeId}
                github={node.github}
                name={sellerDisplayName(node.name)}
                href={href}
              />,
              <span key="state" className="text-muted">
                {state}
              </span>,
              <span key="last" title={format.zoned(node.lastSeenAt)}>
                {lastSeen}
              </span>,
              <span key="first" className="text-dim">
                {dateText(format, node.firstSeenAt)}
              </span>,
            ],
            item: {
              mark: <Robot nodeId={node.nodeId} size={32} />,
              title: (
                <span className="font-mono text-xs">
                  {sellerLabel(node.nodeId, node.github)}
                </span>
              ),
              detail: state,
              value: lastSeen,
              note: 'last seen',
            },
          };
        })}
      />
      <Pager
        label="Sellers not online"
        view={tablePager(query, 'offline', page)}
      />
      {network.truncated ? (
        <p className="mt-2 text-xs text-dim">{INDEX_LIMIT_NOTE}</p>
      ) : null}
    </Section>
  );
}
