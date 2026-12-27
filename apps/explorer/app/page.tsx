import { redirect } from 'next/navigation';
import { Suspense } from 'react';

import { Activity } from '../components/activity';
import { Crew } from '../components/crew';
import { LatestPayouts, MostUsedModels } from '../components/home';
import { PageFrame } from '../components/page-frame';
import { RangeControl } from '../components/range-control';
import { Columns, Section, Waiting } from '../components/ui';
import { PAGES, PRICE_UNIT } from '../lib/constants';
import {
  canonicalPageHref,
  directoryHref,
  movedHomeHref,
  readQuery,
} from '../lib/paging';

export const dynamic = 'force-dynamic';

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const moved = movedHomeHref(params);
  if (moved) redirect(moved);
  const canonical = canonicalPageHref(params);
  if (canonical) redirect(canonical);
  const query = readQuery(params);
  return (
    <PageFrame title="Network" hidden>
      <Section
        title="Sellers online"
        note={PRICE_UNIT}
        more={{
          href: directoryHref(PAGES.sellers, query),
          label: 'All sellers',
        }}
        first
      >
        <Suspense fallback={<Waiting className="h-37 md:h-[161px]" />}>
          <Crew query={query} />
        </Suspense>
      </Section>
      <Section title="Activity" actions={<RangeControl days={query.days} />}>
        <Suspense fallback={<Waiting className="h-80" />}>
          <Activity query={query} />
        </Suspense>
      </Section>
      <Columns>
        <Section
          title="Most used models"
          note="requests"
          more={{
            href: directoryHref(PAGES.models, query),
            label: 'All models',
          }}
        >
          <Suspense fallback={<Waiting className="h-54" />}>
            <MostUsedModels query={query} />
          </Suspense>
        </Section>
        <Section
          title="Latest payouts"
          more={{ href: PAGES.transactions, label: 'All transactions' }}
        >
          <Suspense fallback={<Waiting className="h-54" />}>
            <LatestPayouts />
          </Suspense>
        </Section>
      </Columns>
    </PageFrame>
  );
}
