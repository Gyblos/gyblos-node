import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { MissingPage } from '../../../components/missing-page';
import { ModelActivity } from '../../../components/model-activity';
import { ModelHero, ModelTitle } from '../../../components/model-hero';
import { ModelPrices } from '../../../components/model-prices';
import { OfferPriceHistory } from '../../../components/offer-price-history';
import { PageFrame } from '../../../components/page-frame';
import { pagedRows, Pager } from '../../../components/pager';
import { SellerCell } from '../../../components/seller-cell';
import {
  Addr,
  moneyCell,
  numberCell,
  prefixedColumn,
  SectionTitle,
  Table,
  td,
  Unavailable,
} from '../../../components/ui';
import {
  getCompleteDays,
  getWindowModels,
  getWindowNetwork,
} from '../../../lib/collector';
import type { ModelStat } from '../../../lib/collector-shape';
import {
  ALL_TIME,
  DISPLAY,
  PAGES,
  PAGING,
  PRICE_GROUPS,
  TIME_ZONE,
} from '../../../lib/constants';
import type {
  DiscoverySnapshot,
  OfferedModel,
  Seller,
} from '../../../lib/discovery';
import { getDiscovery } from '../../../lib/discovery-render';
import { count, percent, pricePerMtok } from '../../../lib/format';
import { modelView } from '../../../lib/model-catalog';
import { modelEvidence, modelNow } from '../../../lib/model-page';
import { publishedPath } from '../../../lib/network';
import {
  getOfferPriceHistory,
  type OfferPriceHistory as PriceHistory,
} from '../../../lib/offer-price-history';
import {
  modelFromSlug,
  modelHref,
  modelKey,
  modelListed,
  uptimeRatio,
} from '../../../lib/offers';
import { comparableSource } from '../../../lib/overview-activity';
import {
  directoryHref,
  rangeOf,
  readQuery,
  tablePager,
  type ExplorerQuery,
} from '../../../lib/paging';
import {
  displayRange,
  elapsedWindow,
  previousWindow,
  windowSlots,
  type RangeDays,
} from '../../../lib/range';
import { requestNetwork } from '../../../lib/request-network';
import { requestTimeZone } from '../../../lib/request-time-zone';
import { requestWindow } from '../../../lib/request-window';
import {
  githubByNode,
  namesByNode,
  sellerHref,
} from '../../../lib/seller-identity';
import { SITE } from '../../../lib/site';
import { completeDaysText } from '../../../lib/usage';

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
    ? `Sellers, prices, requests, latency and unserved demand of ${model.modelId} on the Gyblos network.`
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

interface Offer {
  seller: Seller;
  offer: OfferedModel;
}
const OFFER_HEAD = [
  prefixedColumn('Seller', 'seller'),
  { label: 'Context', right: true, sort: 'context' },
  { label: 'Uptime 7 d', right: true, sort: 'uptimeWeek' },
  {
    label: 'Input',
    right: true,
    group: PRICE_GROUPS.offer,
    sort: 'input',
    ascendingFirst: true,
  },
  {
    label: 'Output',
    right: true,
    group: PRICE_GROUPS.offer,
    sort: 'output',
    ascendingFirst: true,
  },
];
const weekUptime = (seller: Seller) => uptimeRatio(seller, DISPLAY.weekWindow);

async function OffersTable({
  discovery,
  offers,
  query,
}: {
  discovery: DiscoverySnapshot;
  offers: Offer[];
  query: ExplorerQuery;
}) {
  const days = rangeOf(query, 'models');
  const { format } = await requestTimeZone();
  const accounts = githubByNode(discovery.network);
  const names = namesByNode(discovery.network);
  const page = pagedRows(query, 'sellers', offers, !discovery.error, {
    context: ({ offer }) => offer.contextTokens,
    uptimeWeek: ({ seller }) => weekUptime(seller),
    input: ({ offer }) => BigInt(offer.pricing.inputAtomicPerMtok),
    output: ({ offer }) => BigInt(offer.pricing.outputAtomicPerMtok),
  });
  return (
    <>
      <SectionTitle
        id="sellers"
        title="Current offers"
        meta={`As of ${format.zoned(discovery.datedAt ?? discovery.generatedAt)}`}
      />
      <Table
        minWidth={DISPLAY.defaultTable}
        sorting={{ query, table: 'sellers' }}
        head={OFFER_HEAD}
        empty={offers.length ? null : 'No current offers for this variant.'}
        footer={
          <Pager
            label="Current offers"
            view={tablePager(query, 'sellers', page)}
          />
        }
      >
        {page.rows.map(({ seller, offer }) => {
          const uptime = weekUptime(seller);
          return (
            <tr key={seller.nodeId} className="border-t border-line">
              <td className={td}>
                <SellerCell
                  nodeId={seller.nodeId}
                  name={names.get(seller.nodeId)}
                  github={accounts.get(seller.nodeId) ?? null}
                  href={sellerHref(seller.nodeId, { ...query, days })}
                >
                  <Addr value={seller.owner} />
                </SellerCell>
              </td>
              <td className={numberCell}>{count(offer.contextTokens)}</td>
              <td className={numberCell}>
                {uptime === undefined ? '—' : percent(uptime)}
              </td>
              <td className={moneyCell}>
                {pricePerMtok(offer.pricing.inputAtomicPerMtok)}
              </td>
              <td className={moneyCell}>
                {pricePerMtok(offer.pricing.outputAtomicPerMtok)}
              </td>
            </tr>
          );
        })}
      </Table>
    </>
  );
}

function sellerIdentities(discovery: DiscoverySnapshot, history: PriceHistory) {
  const nodeIds = history.series.map((item) => item.nodeId);
  const accounts = githubByNode(discovery.network);
  const names = namesByNode(discovery.network);
  return Object.fromEntries(
    nodeIds.map((nodeId) => [
      nodeId,
      {
        name: names.get(nodeId) ?? null,
        github: accounts.get(nodeId) ?? null,
      },
    ]),
  );
}

function otherVariants(
  model: {
    modelId: string;
    variant: string | null;
    quantization: string | null;
  },
  listed: {
    modelId: string;
    variant: string | null;
    quantization: string | null;
  }[],
) {
  const key = modelKey(model);
  const variants = new Map(
    listed
      .filter(
        (item) => item.modelId === model.modelId && modelKey(item) !== key,
      )
      .map((item) => [modelKey(item), item]),
  );
  return [...variants.values()];
}

async function readModel(
  model: {
    modelId: string;
    variant: string | null;
    quantization: string | null;
  },
  days: RangeDays,
) {
  const { network } = await requestNetwork();
  const [discovery, range, complete, history] = await Promise.all([
    getDiscovery(),
    requestWindow(days),
    getCompleteDays(days, false, network),
    getOfferPriceHistory({ model, days }, network),
  ]);
  const elapsed = elapsedWindow(range.window, range.now);
  const before = previousWindow(elapsed);
  const compare = days !== ALL_TIME;
  const [collector, recent, earlier, current, previous] = await Promise.all([
    getWindowModels(range.window, network),
    compare ? getWindowModels(elapsed, network) : null,
    compare ? getWindowModels(before, network) : null,
    compare
      ? getWindowNetwork(
          elapsed,
          windowSlots(elapsed, TIME_ZONE.utc, range.now),
          false,
          network,
        )
      : null,
    compare
      ? getWindowNetwork(
          before,
          windowSlots(before, TIME_ZONE.utc, range.now),
          false,
          network,
        )
      : null,
  ]);
  const comparable = comparableSource(current, previous) !== null;
  return {
    discovery,
    range,
    complete,
    history,
    collector,
    recent: comparable && !recent?.error ? recent : null,
    earlier: comparable && !earlier?.error ? earlier : null,
  };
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
  const days = rangeOf(query, 'models');
  const read = await readModel(model, days);
  const { discovery, range, complete, history, collector } = read;
  const inputs = { model, discovery, collector, complete, history };
  const { evidenced, observed } = modelEvidence(inputs);
  const key = modelKey(model);
  const view = modelView(discovery.models, model.modelId);
  const offers = discovery.sellers.flatMap((seller) =>
    seller.models
      .filter((offer) => modelKey(offer) === key)
      .map((offer) => ({ seller, offer })),
  );
  const find = (models: readonly ModelStat[] | undefined) =>
    models?.find((item) => modelKey(item) === key);
  const stat = find(collector.models);
  if (!evidenced) return <UnlistedModel />;
  return (
    <PageFrame
      title={<ModelTitle modelId={model.modelId} view={view} />}
      list={{
        label: 'Models',
        href: directoryHref(PAGES.models, query, 'models'),
      }}
    >
      <ModelHero
        model={model}
        view={view}
        now={modelNow(offers)}
        known={!discovery.error}
        variants={otherVariants(model, [
          ...discovery.sellers.flatMap((seller) => seller.models),
          ...collector.models,
        ])}
        days={days}
      />
      <SectionTitle
        id={PAGING.anchors.models}
        title={`Activity, ${displayRange(days)}`}
        meta={`Buyer first token, engine speed and unserved demand: ${completeDaysText(days)}`}
        range={{ section: 'models', days }}
      />
      {collector.error ? (
        <p className="text-sm text-muted">
          The metrics collector did not answer for this period.
        </p>
      ) : (
        <ModelActivity
          stat={stat}
          compared={read.recent ? find(read.recent.models) : null}
          previous={read.earlier ? find(read.earlier.models) : null}
          observed={observed}
          days={complete.days}
          modelId={model.modelId}
        />
      )}
      {discovery.error ? (
        <Unavailable title="Current offers" />
      ) : (
        <OffersTable discovery={discovery} offers={offers} query={query} />
      )}
      <OfferPriceHistory
        history={history}
        bySeller
        sellers={sellerIdentities(discovery, history)}
        overview={<ModelPrices history={history} zone={range.format.zone} />}
      />
    </PageFrame>
  );
}
