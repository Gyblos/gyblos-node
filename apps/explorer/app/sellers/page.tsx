import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Suspense } from 'react';

import { PageFrame } from '../../components/page-frame';
import { RangeControl } from '../../components/range-control';
import { SellerFilterControl } from '../../components/seller-filter';
import {
  NotOnline,
  PaidToSellers,
  SellersOnlineChart,
} from '../../components/seller-lists';
import { selectedFilter, SellerOffers } from '../../components/sellers';
import {
  Columns,
  DatedNote,
  Section,
  Unavailable,
  Waiting,
} from '../../components/ui';
import { PAGES, PAGING } from '../../lib/constants';
import { getDiscovery } from '../../lib/discovery-render';
import { count } from '../../lib/format';
import { pageMetadata } from '../../lib/page-meta';
import { canonicalPageHref, readQuery } from '../../lib/paging';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = pageMetadata(
  'Sellers',
  PAGES.sellers,
  'Every Gyblos seller: who is online now, the models and prices they offer, what they received, their uptime and GitHub verification, and who is offline or not published.',
);

export default async function SellersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const canonical = canonicalPageHref(params, PAGES.sellers);
  if (canonical) redirect(canonical);
  const query = readQuery(params, PAGES.sellers);
  const snapshot = await getDiscovery();
  return (
    <PageFrame
      title="Sellers"
      note={
        snapshot.error ? null : (
          <>
            {count(snapshot.sellers.length)} online
            {snapshot.datedAt ? '. ' : null}
            <DatedNote snapshot={snapshot} />
          </>
        )
      }
      actions={
        <>
          <SellerFilterControl selected={selectedFilter(query)} />
          <RangeControl days={query.days} />
        </>
      }
    >
      <div id={PAGING.anchors.sellers} className="scroll-mt-4">
        {snapshot.error ? (
          <Unavailable />
        ) : (
          <Suspense fallback={<Waiting className="h-60" />}>
            <SellerOffers snapshot={snapshot} query={query} />
          </Suspense>
        )}
      </div>
      <Columns>
        <Section title="Sellers online">
          <Suspense fallback={<Waiting className="h-54" />}>
            <SellersOnlineChart query={query} />
          </Suspense>
        </Section>
        <Section title="Paid to sellers" note="USDC">
          <Suspense fallback={<Waiting className="h-54" />}>
            <PaidToSellers snapshot={snapshot} query={query} />
          </Suspense>
        </Section>
      </Columns>
      <Suspense fallback={null}>
        <NotOnline snapshot={snapshot} query={query} />
      </Suspense>
    </PageFrame>
  );
}
