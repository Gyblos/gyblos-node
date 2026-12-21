import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { BuyerChannels } from '../../../components/buyer-channels';
import { TX_AMOUNT_HEAD, TxLine } from '../../../components/channel-txs';
import { PageFrame } from '../../../components/page-frame';
import { pagedRows, Pager } from '../../../components/pager';
import { SellerCell } from '../../../components/seller-cell';
import {
  EmptyRow,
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
        title="First-recipient transactions"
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
        footer={
          <Pager label="First-recipient transactions" view={page.pager} />
        }
      >
        {page.transactions.map((tx) => (
          <TxLine
            key={`${tx.signature}:${tx.instructionIndex}`}
            row={txRow(tx, new Map(), page.treasury)}
            format={format}
          />
        ))}
        {!page.transactions.length && (
          <EmptyRow columns={8}>
            No indexed channel operations listing this address as the first
            recipient.
          </EmptyRow>
        )}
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
  return (
    <>
      <SectionTitle
        title={
          address === page.programId
            ? 'Payments program'
            : address === page.treasury
              ? 'Program treasury'
              : 'Address'
        }
        meta={network.label}
      />
      <p className="font-mono break-all">{address}</p>
      <a
        href={explorerAddressUrl(address, network)}
        className="mt-2 inline-block text-sm text-muted underline underline-offset-2"
      >
        View on Solana Explorer ↗
      </a>
    </>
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
    <PageFrame title={`Gyblos address ${short(address)}`} crumb="Address">
      <AddressHeading address={address} page={page} network={network} />
      <BuyerChannels
        address={address}
        query={query}
        network={network}
        format={format}
      />
      {sellers.total > 0 && (
        <>
          <SectionTitle id={PAGING.anchors.sellers} title="Listed sellers" />
          <Table
            minWidth={DISPLAY.narrowTable}
            head={[prefixedColumn('Seller', 'seller')]}
            footer={
              <Pager
                label="Listed sellers"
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
        <Unavailable title="First-recipient transactions" />
      ) : (
        <RecipientTable page={page} query={query} format={format} />
      )}
    </PageFrame>
  );
}
