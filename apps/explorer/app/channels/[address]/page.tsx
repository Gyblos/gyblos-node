import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { ChannelJourney } from '../../../components/channel-journey';
import { DepositSplit } from '../../../components/deposit-split';
import { ChannelIcon, SellersIcon } from '../../../components/icons';
import { MarkTile } from '../../../components/mark-tile';
import { DetailFrame } from '../../../components/page-frame';
import { programFact, recipientFacts } from '../../../components/payment-facts';
import { SolanaLink } from '../../../components/solana-link';
import { txContext, TxSeller } from '../../../components/transactions';
import { FactList, LongCode, Unavailable } from '../../../components/ui';
import { addressLookup } from '../../../lib/address-lookup';
import { getChainTxs } from '../../../lib/chain-txs';
import { txRow } from '../../../lib/chain-txs-shape';
import { channelStory, channelTitle } from '../../../lib/channel-page';
import { channelHref, explorerAddressUrl } from '../../../lib/config';
import { CHAIN_TXS, PAGES } from '../../../lib/constants';
import { getDiscovery } from '../../../lib/discovery-render';
import { short } from '../../../lib/format';
import { publishedPath } from '../../../lib/network';
import { pageMetadata } from '../../../lib/page-meta';
import { requestNetwork } from '../../../lib/request-network';
import { requestTimeZone } from '../../../lib/request-time-zone';

export const dynamic = 'force-dynamic';

const FRAME = {
  mark: <MarkTile icon={ChannelIcon} size="lg" />,
  up: { label: 'Transactions', href: PAGES.transactions },
  kind: 'Channel',
} as const;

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
      `Channel ${short(address)}`,
      publishedPath(channelHref(address), network),
      `Deposit, settlements, payout and refund of the Gyblos payment channel ${address} on Solana.`,
    ),
    robots: { index: false, follow: true },
  };
}

export default async function ChannelPage({
  params,
}: {
  params: Promise<{ address: string }>;
}) {
  const { address } = await params;
  if (!addressLookup(address)) notFound();
  const { network } = await requestNetwork();
  const [page, snapshot, { format }] = await Promise.all([
    getChainTxs({ channel: address, limit: CHAIN_TXS.channelRows }, network),
    getDiscovery(),
    requestTimeZone(),
  ]);
  if (page.error)
    return (
      <DetailFrame {...FRAME} title="Payment channel">
        <Unavailable />
      </DetailFrame>
    );
  const story = channelStory(page.transactions);
  const [first] = story.steps;
  if (!first) notFound();
  const context = txContext(snapshot, page.treasury, format);
  const row = txRow(first.tx, context.owners, context.treasury);
  return (
    <DetailFrame
      {...FRAME}
      title={channelTitle(story)}
      actions={<SolanaLink href={explorerAddressUrl(address, network)} />}
    >
      <div className="grid gap-3 lg:gap-4">
        <ChannelJourney
          steps={story.steps}
          format={format}
          complete={page.next === null}
        />
        {story.split ? <DepositSplit split={story.split} /> : null}
        <FactList
          rows={[
            {
              icon: SellersIcon,
              label: 'Seller',
              value: <TxSeller row={row} context={context} />,
            },
            {
              icon: ChannelIcon,
              label: 'Channel',
              value: <LongCode value={address} label="channel address" />,
            },
            ...recipientFacts(first.tx.recipients, page.treasury),
            programFact(page.programId),
          ]}
        />
      </div>
    </DetailFrame>
  );
}
