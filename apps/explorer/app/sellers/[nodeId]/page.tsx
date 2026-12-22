import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';

import { StatusDot } from '../../../components/board/status-dot';
import { CopyButton } from '../../../components/copy-button';
import { DetailFrame } from '../../../components/page-frame';
import { RangeControl } from '../../../components/range-control';
import { Robot } from '../../../components/robot';
import { VerifiedMark } from '../../../components/seller-cell';
import {
  SellerOffersSection,
  SellerPayments,
  SellerRecord,
  SellerUsage,
} from '../../../components/seller-detail';
import { DatedNote, Waiting } from '../../../components/ui';
import {
  ALL_TIME,
  NODE_STATE,
  PAGES,
  SELLER_STATUS,
  TIME_ZONE,
} from '../../../lib/constants';
import { getDiscovery } from '../../../lib/discovery-render';
import { short } from '../../../lib/format';
import { publishedPath } from '../../../lib/network';
import { getOfferPriceHistory } from '../../../lib/offer-price-history';
import { directoryHref, readQuery } from '../../../lib/paging';
import { lifetimeWindow, windowSlots } from '../../../lib/range';
import { requestNetwork } from '../../../lib/request-network';
import { requestNow } from '../../../lib/request-now';
import { requestTimeZone } from '../../../lib/request-time-zone';
import { sellerHref } from '../../../lib/seller-identity';
import { missingSellerHistory, sellerNodeId } from '../../../lib/seller-page';
import {
  SELLER_STATUS_LABELS,
  sellerProfile,
  unknownSeller,
} from '../../../lib/seller-profile';
import { getSellerStats } from '../../../lib/seller-stats';
import { SITE } from '../../../lib/site';

export const dynamic = 'force-dynamic';

interface Props {
  params: Promise<{ nodeId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const nodeId = sellerNodeId((await params).nodeId);
  if (!nodeId) return {};
  const { network } = await requestNetwork();
  const path = publishedPath(sellerHref(nodeId), network);
  const snapshot = await getDiscovery();
  const known =
    !snapshot.error &&
    sellerProfile(nodeId, snapshot).status !== SELLER_STATUS.unknown;
  const title = `Seller ${short(nodeId)} · ${SITE.name}`;
  const description = `Status, uptime, models, prices, requests and payments of the Gyblos seller ${nodeId}.`;
  return {
    title,
    description,
    alternates: { canonical: path },
    ...(known ? {} : { robots: { index: false, follow: true } }),
    openGraph: { type: 'website', url: path, title, description },
    twitter: { title, description },
  };
}

export default async function SellerPage({ params, searchParams }: Props) {
  const nodeId = sellerNodeId((await params).nodeId);
  if (!nodeId) notFound();
  const query = readQuery(await searchParams, sellerHref(nodeId));
  const { days } = query;
  const now = requestNow();
  const lifetime = lifetimeWindow(now);
  const { network } = await requestNetwork();
  const [snapshot, stats, history] = await Promise.all([
    getDiscovery(),
    getSellerStats(
      nodeId,
      lifetime,
      windowSlots(lifetime, TIME_ZONE.utc, now),
      false,
      network,
    ),
    getOfferPriceHistory({ nodeId, days }, network),
  ]);
  if (
    unknownSeller(nodeId, snapshot, stats) &&
    (await missingSellerHistory(history, days, () =>
      getOfferPriceHistory({ nodeId, days: ALL_TIME }, network),
    ))
  )
    notFound();
  const profile = sellerProfile(nodeId, snapshot);
  const { format } = await requestTimeZone();
  return (
    <DetailFrame
      mark={<Robot nodeId={nodeId} size={48} />}
      up={{ label: 'Sellers', href: directoryHref(PAGES.sellers, query) }}
      title={short(nodeId)}
      code
      aside={
        <>
          <CopyButton value={nodeId} label="node ID" />
          <VerifiedMark github={profile.github} />
          {snapshot.error ? null : profile.status === NODE_STATE.online ? (
            <StatusDot label="Online" />
          ) : (
            <span className="text-dim">
              {SELLER_STATUS_LABELS[profile.status]}
            </span>
          )}
          <span className="text-dim">
            <DatedNote snapshot={snapshot} />
          </span>
        </>
      }
      actions={<RangeControl days={days} />}
    >
      <Suspense fallback={<Waiting className="h-80" />}>
        <SellerUsage profile={profile} query={query} />
      </Suspense>
      <SellerOffersSection
        profile={profile}
        snapshot={snapshot}
        history={history}
        query={query}
      />
      <Suspense fallback={<Waiting className="mt-13" />}>
        <SellerPayments owner={profile.owner} snapshot={snapshot} />
      </Suspense>
      <SellerRecord profile={profile} format={format} />
    </DetailFrame>
  );
}
