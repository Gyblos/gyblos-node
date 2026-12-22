import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';

import { StatusDot } from '../../../components/board/status-dot';
import { MissingPage } from '../../../components/missing-page';
import {
  ModelSellers,
  ModelUsage,
  OtherVersions,
} from '../../../components/model-detail';
import { ModelLogo } from '../../../components/model-logo';
import { DetailFrame } from '../../../components/page-frame';
import { RangeControl } from '../../../components/range-control';
import { DatedNote, Waiting } from '../../../components/ui';
import { getCompleteDays, getWindowModels } from '../../../lib/collector';
import { PAGES } from '../../../lib/constants';
import { getDiscovery } from '../../../lib/discovery-render';
import { modelMaker, modelView } from '../../../lib/model-catalog';
import { modelEvidence } from '../../../lib/model-page';
import { publishedPath } from '../../../lib/network';
import { getOfferPriceHistory } from '../../../lib/offer-price-history';
import {
  modelFromSlug,
  modelHref,
  modelKey,
  modelListed,
} from '../../../lib/offers';
import { directoryHref, readQuery } from '../../../lib/paging';
import type { RangeDays } from '../../../lib/range';
import { requestNetwork } from '../../../lib/request-network';
import { requestWindow } from '../../../lib/request-window';
import { SITE } from '../../../lib/site';
import { summarizeUsage } from '../../../lib/usage';

export const dynamic = 'force-dynamic';
type Params = Promise<{ slug: string }>;

export async function generateMetadata({
  params,
}: {
  params: Params;
}): Promise<Metadata> {
  const model = modelFromSlug((await params).slug);
  if (!model) return {};
  const { network } = await requestNetwork();
  const path = publishedPath(modelHref(model), network);
  const discovery = await getDiscovery();
  const known = modelListed(discovery, model);
  const title = known
    ? `${model.modelId} · ${SITE.name}`
    : `Model · ${SITE.name}`;
  const description = known
    ? `Sellers, prices, requests, first token and speed of ${model.modelId} on the Gyblos network.`
    : 'Model not currently listed on the Gyblos network.';
  return {
    title,
    description,
    alternates: { canonical: path },
    ...(known ? {} : { robots: { index: false, follow: true } }),
    openGraph: { type: 'website', url: path, title, description },
    twitter: { title, description },
  };
}

type Model = NonNullable<ReturnType<typeof modelFromSlug>>;

function otherVersions(model: Model, listed: readonly Model[]) {
  const key = modelKey(model);
  const versions = new Map(
    listed
      .filter(
        (item) => item.modelId === model.modelId && modelKey(item) !== key,
      )
      .map((item) => [modelKey(item), item]),
  );
  return [...versions.values()];
}

async function readModel(model: Model, days: RangeDays) {
  const [{ network }, { window }] = await Promise.all([
    requestNetwork(),
    requestWindow(days),
  ]);
  const [discovery, collector, complete, history] = await Promise.all([
    getDiscovery(),
    getWindowModels(window, network),
    getCompleteDays(days, false, network),
    getOfferPriceHistory({ model, days }, network),
  ]);
  return { discovery, collector, complete, history };
}

function UnlistedModel() {
  return (
    <MissingPage
      title="Model not listed"
      reason="Model not currently listed on the Gyblos network."
      list={{ href: PAGES.models, label: 'All models' }}
      otherNetwork
    />
  );
}

export default async function ModelPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const model = modelFromSlug((await params).slug);
  if (!model) notFound();
  const query = readQuery(await searchParams, modelHref(model));
  const { discovery, collector, complete, history } = await readModel(
    model,
    query.days,
  );
  if (
    !modelEvidence({ model, discovery, collector, complete, history }).evidenced
  )
    return <UnlistedModel />;
  const key = modelKey(model);
  const view = modelView(discovery.models, model.modelId);
  const offers = discovery.sellers.flatMap((seller) =>
    seller.models
      .filter((offer) => modelKey(offer) === key)
      .map((offer) => ({ seller, offer })),
  );
  const asked =
    summarizeUsage(complete).demand.find(
      ([modelId]) => modelId === model.modelId,
    )?.[1] ?? 0;
  const version = [model.variant, model.quantization].filter(Boolean).join(' ');
  return (
    <DetailFrame
      mark={<ModelLogo modelId={model.modelId} view={view} size="lg" />}
      up={{ label: 'Models', href: directoryHref(PAGES.models, query) }}
      kind={modelMaker(view)}
      title={
        <>
          {model.modelId}
          {version ? <span className="text-dim"> {version}</span> : null}
        </>
      }
      aside={
        <>
          {offers.length ? <StatusDot label="On offer now" /> : null}
          <span className="text-dim">
            <DatedNote snapshot={discovery} />
          </span>
        </>
      }
      actions={<RangeControl days={query.days} />}
    >
      <Suspense fallback={<Waiting className="h-80" />}>
        <ModelUsage
          stat={collector.models.find((item) => modelKey(item) === key)}
          known={!collector.error}
          offers={offers}
          query={query}
        />
      </Suspense>
      <ModelSellers
        offers={offers}
        snapshot={discovery}
        history={history}
        asked={asked}
        query={query}
      />
      <OtherVersions
        versions={otherVersions(model, [
          ...discovery.sellers.flatMap((seller) => seller.models),
          ...collector.models,
        ])}
        query={query}
      />
    </DetailFrame>
  );
}
