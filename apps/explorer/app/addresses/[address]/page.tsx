import { Wallet } from 'lucide-react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { Flow } from '../../../components/board/animated-number';
import { FigureStrip } from '../../../components/board/figure-strip';
import { TextLink } from '../../../components/board/text-link';
import { BuyerChannels } from '../../../components/channels';
import { CopyButton } from '../../../components/copy-button';
import { DataTable } from '../../../components/data-table';
import { MarkTile } from '../../../components/mark-tile';
import { DetailFrame } from '../../../components/page-frame';
import { Pager } from '../../../components/pager';
import { sellerLabel } from '../../../components/seller-cell';
import { SolanaLink } from '../../../components/solana-link';
import { txColumns, txContext, txRows } from '../../../components/transactions';
import { EmptyPanel, Section, Unavailable } from '../../../components/ui';
import { addressLookup } from '../../../lib/address-lookup';
import { getChannelTable } from '../../../lib/chain-channels';
import { getTransactionTable } from '../../../lib/chain-txs';
import { addressHref, explorerAddressUrl } from '../../../lib/config';
import { ALL_TIME, DISPLAY, PAGING } from '../../../lib/constants';
import type { DiscoverySnapshot } from '../../../lib/discovery';
import { getDiscovery } from '../../../lib/discovery-render';
import { countFigure } from '../../../lib/figures';
import { short } from '../../../lib/format';
import { publishedPath } from '../../../lib/network';
import { pageMetadata } from '../../../lib/page-meta';
import { readQuery } from '../../../lib/paging';
import {
  payoutsFigure,
  readReceived,
  receivedFigure,
} from '../../../lib/received';
import { requestNetwork } from '../../../lib/request-network';
import { requestTimeZone } from '../../../lib/request-time-zone';
import { githubByNode, sellerHref } from '../../../lib/seller-identity';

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

function AddressRole({
  address,
  program,
  snapshot,
}: {
  address: string;
  program: { programId: string; treasury: string };
  snapshot: DiscoverySnapshot;
}) {
  if (address === program.programId) return 'Payments program';
  if (address === program.treasury) return 'Program treasury';
  const owned = snapshot.sellers.filter((seller) => seller.owner === address);
  if (!owned.length)
    return snapshot.error ? 'Address, sellers unavailable' : 'Address';
  const accounts = githubByNode(snapshot.network);
  return (
    <span className="flex flex-wrap gap-x-1.5">
      {owned.length === 1 ? 'Wallet of seller' : 'Wallet of sellers'}
      {owned.map(({ nodeId }) => (
        <TextLink
          key={nodeId}
          variant="quiet"
          href={sellerHref(nodeId)}
          className="font-mono text-xs leading-5 text-muted"
        >
          {sellerLabel(nodeId, accounts.get(nodeId) ?? null)}
        </TextLink>
      ))}
    </span>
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
  const [snapshot, table, channels, received, { format }] = await Promise.all([
    getDiscovery(),
    getTransactionTable(query, address, network),
    getChannelTable(query, address, network),
    readReceived(ALL_TIME, address),
    requestTimeZone(),
  ]);
  const context = txContext(snapshot, table.treasury, format, query);
  return (
    <DetailFrame
      mark={<MarkTile icon={<Wallet aria-hidden />} tone="payout" size="lg" />}
      up={<AddressRole address={address} program={table} snapshot={snapshot} />}
      title={short(address, DISPLAY.signatureEdge, DISPLAY.signatureEdge)}
      code
      aside={<CopyButton value={address} label="address" />}
      actions={<SolanaLink href={explorerAddressUrl(address, network)} />}
    >
      <FigureStrip
        items={[
          {
            label: 'Received',
            value: (
              <span className="text-money">
                <Flow figure={receivedFigure(received, address)} />
              </span>
            ),
          },
          {
            label: 'Payouts',
            value: <Flow figure={payoutsFigure(received, address)} />,
          },
          {
            label: 'Transactions',
            value: <Flow figure={countFigure(table.total)} />,
          },
          {
            label: 'Channels as a buyer',
            value: <Flow figure={countFigure(channels.total)} />,
          },
        ]}
      />
      <Section id={PAGING.anchors.transactions} title="Transactions">
        {table.error ? (
          <Unavailable />
        ) : table.transactions.length ? (
          <>
            <DataTable
              label="Transactions"
              columns={txColumns(false)}
              rows={txRows(table.transactions, context, false)}
            />
            <Pager label="Transactions" view={table.pager} />
          </>
        ) : (
          <EmptyPanel>
            {query.before ? 'No older transactions.' : 'No transactions yet.'}
          </EmptyPanel>
        )}
      </Section>
      <BuyerChannels table={channels} context={context} network={network} />
    </DetailFrame>
  );
}
