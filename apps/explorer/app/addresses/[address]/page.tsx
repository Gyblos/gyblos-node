import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';

import { Flow } from '../../../components/board/animated-number';
import { FigureStrip } from '../../../components/board/figure-strip';
import { TextLink } from '../../../components/board/text-link';
import { BuyerChannels } from '../../../components/channels';
import { CopyButton } from '../../../components/copy-button';
import {
  AddressIcon,
  ChannelIcon,
  PaidOutIcon,
  ReceivedIcon,
  TransactionsIcon,
} from '../../../components/icons';
import { MarkTile } from '../../../components/mark-tile';
import { DetailFrame } from '../../../components/page-frame';
import { sellerLabel } from '../../../components/seller-cell';
import { SolanaLink } from '../../../components/solana-link';
import { TransactionList, txContext } from '../../../components/transactions';
import { EmptyPanel, Section } from '../../../components/ui';
import { addressLookup } from '../../../lib/address-lookup';
import { getChannelTable } from '../../../lib/chain-channels';
import { getChainTxs, getTransactionTable } from '../../../lib/chain-txs';
import {
  addressHref,
  channelHref,
  explorerAddressUrl,
  type ExplorerNetwork,
} from '../../../lib/config';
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

const PROGRAM_ROLES = {
  programId: {
    role: 'Payments program',
    about: 'Every payment channel runs on this program.',
  },
  treasury: {
    role: 'Gyblos fee treasury',
    about: 'The Gyblos fee of every payout goes to this address.',
  },
} as const;

function programRole(
  address: string,
  program: { programId: string; treasury: string },
) {
  if (address === program.programId) return PROGRAM_ROLES.programId;
  return address === program.treasury ? PROGRAM_ROLES.treasury : null;
}

function AddressRole({
  address,
  snapshot,
}: {
  address: string;
  snapshot: DiscoverySnapshot;
}) {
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

async function isChannel(address: string, network: ExplorerNetwork) {
  const { transactions } = await getChainTxs(
    { channel: address, limit: 1 },
    network,
  );
  return transactions.length > 0;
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
    getTransactionTable(query, { recipient: address }, network),
    getChannelTable(query, address, network),
    readReceived(ALL_TIME, address),
    requestTimeZone(),
  ]);
  if (
    table.total === 0 &&
    channels.total === 0 &&
    (await isChannel(address, network))
  )
    redirect(channelHref(address));
  const context = txContext(snapshot, table.treasury, format, query);
  const known = programRole(address, table);
  const head = {
    mark: <MarkTile icon={AddressIcon} tone="payout" size="lg" />,
    title: short(address, DISPLAY.signatureEdge, DISPLAY.signatureEdge),
    code: true,
    aside: <CopyButton value={address} label="address" />,
    actions: <SolanaLink href={explorerAddressUrl(address, network)} />,
  } as const;
  if (known)
    return (
      <DetailFrame {...head} up={known.role}>
        <EmptyPanel>{known.about}</EmptyPanel>
      </DetailFrame>
    );
  const onlyBuyer = table.total === 0 && Boolean(channels.total);
  return (
    <DetailFrame
      {...head}
      up={<AddressRole address={address} snapshot={snapshot} />}
    >
      <FigureStrip
        items={[
          {
            icon: ReceivedIcon,
            label: 'Received',
            value: (
              <span className="text-money">
                <Flow figure={receivedFigure(received, address)} />
              </span>
            ),
          },
          {
            icon: PaidOutIcon,
            label: 'Payouts',
            value: <Flow figure={payoutsFigure(received, address)} />,
          },
          {
            icon: TransactionsIcon,
            label: 'Transactions',
            value: <Flow figure={countFigure(table.total)} />,
          },
          {
            icon: ChannelIcon,
            label: 'Channels as a buyer',
            value: <Flow figure={countFigure(channels.total)} />,
          },
        ]}
      />
      {onlyBuyer ? null : (
        <Section id={PAGING.anchors.transactions} title="Transactions">
          <TransactionList table={table} context={context} seller={false} />
        </Section>
      )}
      <BuyerChannels table={channels} context={context} network={network} />
    </DetailFrame>
  );
}
