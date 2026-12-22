import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Suspense } from 'react';

import {
  ModelCategoryFilter,
  ModelTable,
  OutputPrices,
  UnservedModels,
} from '../../components/models';
import { PageFrame } from '../../components/page-frame';
import { RangeControl } from '../../components/range-control';
import { Columns, DatedNote, Section, Waiting } from '../../components/ui';
import {
  PAGES,
  PAGING,
  PRICE_UNIT,
  WHOLE_DAYS_NOTE,
} from '../../lib/constants';
import { getDiscovery } from '../../lib/discovery-render';
import { count } from '../../lib/format';
import { summarizeOffers } from '../../lib/offers';
import { pageMetadata } from '../../lib/page-meta';
import { canonicalPageHref, readQuery } from '../../lib/paging';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = pageMetadata(
  'Models',
  PAGES.models,
  'Every model on the Gyblos network: how many sellers offer it now, the lowest paid prices, context and what was served free and paid.',
);

export default async function ModelsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const canonical = canonicalPageHref(params, PAGES.models);
  if (canonical) redirect(canonical);
  const query = readQuery(params, PAGES.models);
  const snapshot = await getDiscovery();
  return (
    <PageFrame
      title="Models"
      note={
        snapshot.error ? null : (
          <>
            {count(summarizeOffers(snapshot).models.size)} on offer
            {snapshot.datedAt ? '. ' : null}
            <DatedNote snapshot={snapshot} />
          </>
        )
      }
      actions={
        <>
          <Suspense fallback={null}>
            <ModelCategoryFilter query={query} />
          </Suspense>
          <RangeControl days={query.days} />
        </>
      }
    >
      <div id={PAGING.anchors.models} className="scroll-mt-4">
        <Suspense fallback={<Waiting className="h-60" />}>
          <ModelTable query={query} />
        </Suspense>
      </div>
      <Columns>
        <Section title="Output price" note={PRICE_UNIT}>
          <Suspense fallback={<Waiting />}>
            <OutputPrices query={query} />
          </Suspense>
        </Section>
        <Section
          title="Asked for, no seller online"
          note={`requests, ${WHOLE_DAYS_NOTE}`}
        >
          <Suspense fallback={<Waiting />}>
            <UnservedModels query={query} />
          </Suspense>
        </Section>
      </Columns>
    </PageFrame>
  );
}
