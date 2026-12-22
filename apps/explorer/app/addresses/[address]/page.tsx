import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { cx } from '../../../components/board/cx';
import { SURFACE } from '../../../components/board/styles';
import { BuyerChannels } from '../../../components/buyer-channels';
import { TX_AMOUNT_HEAD, TxLine } from '../../../components/channel-txs';
import { PageFrame } from '../../../components/page-frame';
import { pagedRows, Pager } from '../../../components/pager';
import { SellerCell } from '../../../components/seller-cell';
import {
  prefixedColumn,
  SectionTitle,
  Table,
  td,
  Unavailable,
} from '../../../components/ui';
import { addressLookup } from '../../../lib/address-lookup';
import { getTransactionTable } from '../../../lib/chain-txs';
import { txRow } from '../../../lib/chain-txs-shape';
import {
  addressHref,
  explorerAddressUrl,
  type ExplorerNetwork,
} from '../../../lib/config';
import { DISPLAY, PAGING } from '../../../lib/constants';
import { getDiscovery } from '../../../lib/discovery-render';
import { short, type ZoneFormat } from '../../../lib/format';
import { publishedPath } from '../../../lib/network';
import { pageMetadata } from '../../../lib/page-meta';
import { readQuery, tablePager, type ExplorerQuery } from '../../../lib/paging';
import { requestNetwork } from '../../../lib/request-network';
import { requestTimeZone } from '../../../lib/request-time-zone';
import { githubByNode, namesByNode } from '../../../lib/seller-identity';

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ address: string }>;
}): Promise<Metadata> {
  const { address } = await params;
  if (!addressLookup(address)) return {};
  const { network } = await requestNetwork();
  return {
    ...pageMetadata(
      `Address ${short(address)}`,
      publishedPath(addressHref(address), network),
      `Gyblos payment channels, sellers and transactions of the Solana address ${address}.`,
    ),
    robots: { index: false, follow: true },
  };
}

const RECEIVED = 'Received as seller';

function RecipientTable({
  page,
  query,
  format,
}: {
  page: Awaited<ReturnType<typeof getTransactionTable>>;
  query: ExplorerQuery;
  format: ZoneFormat;
}) {
  return (
    <>
      <SectionTitle
        id={PAGING.anchors.transactions}
        title={RECEIVED}
        meta="Newest first · All time"
      />
      <Table
        minWidth={DISPLAY.txTable}
        head={[
          { label: 'Time' },
          prefixedColumn('Type', 'operation'),
          ...TX_AMOUNT_HEAD,
          { label: 'Transaction' },
          { label: 'Channel' },
        ]}
        empty={
          page.transactions.length
            ? null
            : 'No Gyblos channel names this address as its first recipient.'
        }
        footer={<Pager label={RECEIVED} view={page.pager} />}
      >
        {page.transactions.map((tx) => (
          <TxLine
            key={`${tx.signature}:${tx.instructionIndex}`}
            row={txRow(tx, new Map(), page.treasury)}
            format={format}
          />
        ))}
      </Table>
    </>
  );
}

function AddressHeading({
  address,
  page,
  network,
}: {
  address: string;
  page: { programId: string; treasury: string };
  network: ExplorerNetwork;
}) {
  const role =
    address === page.programId
      ? 'Payments program'
      : address === page.treasury
        ? 'Program treasury'
        : null;
  return (
    <section
      aria-label="Address summary"
      className={cx('mt-4 grid justify-items-start gap-4 p-5', SURFACE.panel)}
    >
      <dl className="grid gap-4 text-sm">
        <div>
          <dt className="text-muted">Address</dt>
          <dd className="font-mono break-all">{address}</dd>
        </div>
        <div>
          <dt className="text-muted">Network</dt>
          <dd>{network.label}</dd>
        </div>
        {role ? (
          <div>
            <dt className="text-muted">Role</dt>
            <dd>{role}</dd>
          </div>
        ) : null}
      </dl>
      <a
        href={explorerAddressUrl(address, network)}
        className="text-sm underline decoration-line underline-offset-2"
      >
        View on Solana Explorer ↗
      </a>
    </section>
  );
}

export default async function AddressPage({
  params,
  searchParams,
}: {
  params: Promise<{ address: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { address } = await params;
  if (!addressLookup(address)) notFound();
  const query = readQuery(await searchParams, addressHref(address));
  const { network } = await requestNetwork();
  const [discovery, page, { format }] = await Promise.all([
    getDiscovery(),
    getTransactionTable(query, address, network),
    requestTimeZone(),
  ]);
  const sellers = pagedRows(
    query,
    'sellers',
    discovery.sellers.filter((seller) => seller.owner === address),
    !discovery.error,
  );
  const names = namesByNode(discovery.network);
  const accounts = githubByNode(discovery.network);
  return (
    <PageFrame title={short(address)} list={{ label: 'Addresses' }}>
      <AddressHeading address={address} page={page} network={network} />
      <BuyerChannels
        address={address}
        query={query}
        network={network}
        format={format}
      />
      {sellers.total > 0 && (
        <>
          <SectionTitle id={PAGING.anchors.sellers} title="Sellers owned" />
          <Table
            minWidth={DISPLAY.narrowTable}
            head={[prefixedColumn('Seller', 'seller')]}
            footer={
              <Pager
                label="Sellers owned"
                view={tablePager(query, 'sellers', sellers)}
              />
            }
          >
            {sellers.rows.map((seller) => (
              <tr key={seller.nodeId} className="border-t border-line">
                <td className={td}>
                  <SellerCell
                    nodeId={seller.nodeId}
                    github={accounts.get(seller.nodeId) ?? null}
                    name={names.get(seller.nodeId)}
                  />
                </td>
              </tr>
            ))}
          </Table>
        </>
      )}
      {discovery.error && (
        <p className="mt-4 text-sm text-muted">Seller lookup unavailable.</p>
      )}
      {page.error ? (
        <Unavailable title={RECEIVED} />
      ) : (
        <RecipientTable page={page} query={query} format={format} />
      )}
    </PageFrame>
  );
}
