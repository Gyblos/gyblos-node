import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Suspense } from 'react';

import { PageFrame } from '../../components/page-frame';
import { RangeControl } from '../../components/range-control';
import { Stats } from '../../components/stats';
import { Waiting } from '../../components/ui';
import { PAGES } from '../../lib/constants';
import { pageMetadata } from '../../lib/page-meta';
import { canonicalPageHref, readQuery } from '../../lib/paging';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = pageMetadata(
  'Stats',
  PAGES.stats,
  'Gyblos usage and payments over a range: free and paid requests, success, buyers, settled USDC, fees and refunds, period by period.',
);

export default async function StatsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const canonical = canonicalPageHref(params, PAGES.stats);
  if (canonical) redirect(canonical);
  const { days } = readQuery(params, PAGES.stats);
  return (
    <PageFrame title="Stats" actions={<RangeControl days={days} />}>
      <Suspense fallback={<Waiting className="h-120" />}>
        <Stats days={days} />
      </Suspense>
    </PageFrame>
  );
}
