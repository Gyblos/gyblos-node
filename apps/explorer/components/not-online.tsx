import Link from 'next/link';

import { DISPLAY, PAGING } from '../lib/constants';
import { short, type ZoneFormat } from '../lib/format';
import {
  notOnline,
  type GithubAccount,
  type NetworkStatus,
} from '../lib/network-status';
import { tablePager, type ExplorerQuery } from '../lib/paging';
import {
  emptyOfflineMessage,
  notOnlineMeta,
  sellerDisplayName,
  sellerHref,
} from '../lib/seller-identity';
import { SELLER_STATUS_LABELS } from '../lib/seller-profile';
import { Chip } from './board/chip';
import { pagedRows, Pager } from './pager';
import { SellerCell } from './seller-cell';
import { prefixedColumn, SectionTitle, Table, td, timeCell } from './ui';

export function NotOnline({
  query,
  network,
  accounts,
  format,
}: {
  query: ExplorerQuery;
  network: NetworkStatus | null;
  accounts: Map<string, GithubAccount> | null;
  format: ZoneFormat;
}) {
  return (
    <>
      {network ? (
        <>
          <NotOnlineTable
            query={query}
            network={network}
            accounts={accounts}
            format={format}
          />
          {network.truncated ? (
            <p className="mt-2 text-xs text-dim">
              The index reached one of its limits: these lists and their counts
              may be incomplete.
            </p>
          ) : null}
        </>
      ) : (
        <p className="mt-2 text-xs text-dim">
          The index&apos;s network status could not be read: offline and not
          published sellers are unknown.
        </p>
      )}
    </>
  );
}

const listed = (
  nodes: NetworkStatus['nodes'],
  accounts: Map<string, GithubAccount> | null,
) => nodes.filter((node) => !accounts || accounts.has(node.nodeId));

const emptyText = (
  network: NetworkStatus,
  accounts: Map<string, GithubAccount> | null,
) =>
  emptyOfflineMessage(
    listed(network.nodes, accounts).length,
    accounts !== null,
    !network.truncated,
  );

function NotOnlineTable({
  query,
  network,
  accounts,
  format,
}: {
  query: ExplorerQuery;
  network: NetworkStatus;
  accounts: Map<string, GithubAccount> | null;
  format: ZoneFormat;
}) {
  const nodes = listed(notOnline(network), accounts);
  const page = pagedRows(query, 'offline', nodes, !network.truncated, {
    lastSeen: (node) => node.lastSeenAt,
    firstSeen: (node) => node.firstSeenAt,
  });
  return (
    <>
      <SectionTitle
        id={PAGING.anchors.offline}
        title="Not online"
        meta={notOnlineMeta(network, accounts ? nodes.length : null)}
      />
      <Table
        minWidth={DISPLAY.defaultTable}
        sorting={{ query, table: 'offline' }}
        empty={nodes.length ? null : emptyText(network, accounts)}
        head={[
          prefixedColumn('Seller', 'seller'),
          prefixedColumn('Status', 'chip'),
          { label: 'Last seen', sort: 'lastSeen' },
          { label: 'First seen', sort: 'firstSeen' },
        ]}
        footer={
          <Pager label="Not online" view={tablePager(query, 'offline', page)} />
        }
      >
        {page.rows.map((node) => (
          <tr key={node.nodeId} className="border-t border-line">
            <td className={`${td} font-mono`} title={`Node ID ${node.nodeId}`}>
              <SellerCell
                nodeId={node.nodeId}
                github={node.github}
                name={sellerDisplayName(node.name)}
                href={sellerHref(node.nodeId, query)}
              >
                {node.github ? (
                  <Link
                    href={sellerHref(node.nodeId, query)}
                    title={node.nodeId}
                  >
                    {short(node.nodeId)}
                  </Link>
                ) : null}
              </SellerCell>
            </td>
            <td className={td}>
              <Chip>{SELLER_STATUS_LABELS[node.state]}</Chip>
            </td>
            <td className={timeCell} title={format.zoned(node.lastSeenAt)}>
              {format.minute(node.lastSeenAt)}
            </td>
            <td className={timeCell} title={format.zoned(node.firstSeenAt)}>
              {format.minute(node.firstSeenAt)}
            </td>
          </tr>
        ))}
      </Table>
    </>
  );
}
