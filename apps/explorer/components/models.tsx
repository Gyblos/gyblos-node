import { getCompleteDays, getWindowModels } from '../lib/collector';
import type { ModelStat } from '../lib/collector-shape';
import { HOME } from '../lib/constants';
import type { DiscoverySnapshot } from '../lib/discovery';
import { getDiscovery } from '../lib/discovery-render';
import { noUnservedText } from '../lib/empty-text';
import { countFigure } from '../lib/figures';
import { count } from '../lib/format';
import {
  categoryFilter,
  modelView,
  type CatalogModels,
} from '../lib/model-catalog';
import {
  modelFigures,
  modelPrices,
  modelRows,
  offerPrice,
  type ModelRow,
} from '../lib/model-table';
import {
  modelHref,
  modelKey,
  offersByModel,
  type ModelOffers,
} from '../lib/offers';
import { tablePager, type ExplorerQuery } from '../lib/paging';
import { requestNetwork } from '../lib/request-network';
import { requestWindow } from '../lib/request-window';
import { SELLERS_EMPTY } from '../lib/seller-identity';
import { summarizeUsage } from '../lib/usage';
import { requestsMeasured } from './activity-report';
import { Flow } from './board/animated-number';
import type { SidesFigure } from './board/constants';
import { Sides } from './board/figure-strip';
import { RankList, type RankRow } from './board/rank-list';
import { CategoryControl } from './category-control';
import { CreditsControl } from './credits-control';
import { CREDITS_DETAIL, WithCredits } from './credits-mark';
import { DataTable, type Column, type EntryRow } from './data-table';
import { ModelLogo } from './model-logo';
import {
  CONTEXT_COLUMN,
  contextText,
  PRICE_COLUMNS,
  priceCells,
  priceItem,
} from './offer-cells';
import { pagedRows, Pager } from './pager';
import { EmptyPanel, ModelName, NONE, Price, Unavailable } from './ui';

const COLUMNS: readonly Column[] = [
  { label: 'Model' },
  { label: 'Sellers', right: true, wide: true },
  ...PRICE_COLUMNS,
  CONTEXT_COLUMN,
  { label: 'Requests', right: true },
  { label: 'Success', right: true, wide: true },
  { label: 'First token', right: true },
  { label: 'Tokens/s', right: true },
];
const SORTS = {
  input: ({ now }: ModelRow) => offerPrice(now, 'input') ?? undefined,
  output: ({ now }: ModelRow) => offerPrice(now, 'output') ?? undefined,
  context: ({ now }: ModelRow) => now?.context,
};

const NO_REQUESTS: SidesFigure = { single: { value: 0, kind: 'count' } };

export const sellersText = (sellers: number) =>
  `${count(sellers)} ${sellers === 1 ? 'seller' : 'sellers'}`;
const freeText = ({ free, sellers }: ModelOffers) =>
  free && free < sellers ? `, ${count(free)} free` : '';

const creditsText = ({ credits, sellers }: ModelOffers) =>
  !credits
    ? ''
    : credits < sellers
      ? `, ${count(credits)} with credits`
      : CREDITS_DETAIL;

const fullName = (model: ModelRow) =>
  [model.modelId, model.variant, model.quantization].filter(Boolean).join(' ');

function modelEntry(
  row: ModelRow,
  models: Readonly<CatalogModels>,
  query: ExplorerQuery,
  known: { offers: boolean; measured: boolean },
): EntryRow {
  const { modelId, now } = row;
  const figures = modelFigures(row);
  const prices = modelPrices(now);
  return {
    key: modelKey(row),
    href: modelHref(row, query.days),
    cells: [
      <WithCredits
        key="model"
        accepted={Boolean(now?.credits)}
        shorten
        title={`${count(now?.credits ?? 0)} of ${sellersText(now?.sellers ?? 0)} accept Gyblos credits`}
      >
        <ModelName {...row} days={query.days} models={models} />
      </WithCredits>,
      now ? count(now.sellers) + freeText(now) : known.offers ? 0 : NONE,
      ...priceCells(prices),
      now ? count(now.context) : NONE,
      <Sides
        key="requests"
        value={figures.requests ?? (known.measured ? NO_REQUESTS : null)}
      />,
      <Sides key="success" value={figures.success} />,
      <Sides key="first" value={figures.firstToken} />,
      <Sides key="speed" value={figures.speed} />,
    ],
    item: {
      mark: (
        <ModelLogo
          modelId={modelId}
          view={modelView(models, modelId)}
          size="md"
        />
      ),
      title: fullName(row),
      detail: now
        ? `${sellersText(now.sellers)}${freeText(now)}${creditsText(now)}, ${contextText(now.context)}`
        : known.offers
          ? 'No seller online'
          : 'Offers unknown',
      ...priceItem(prices),
    },
  };
}

const listedModels = (
  snapshot: DiscoverySnapshot,
  stats: { models: ModelStat[]; error: string | null },
) =>
  modelRows(
    snapshot.error ? new Map() : offersByModel(snapshot.sellers),
    stats.error ? [] : stats.models,
  );

const readModels = async (query: ExplorerQuery) => {
  const [snapshot, { window }, { network }] = await Promise.all([
    getDiscovery(),
    requestWindow(query.days),
    requestNetwork(),
  ]);
  const [stats, measured] = await Promise.all([
    getWindowModels(window, network),
    requestsMeasured(query.days),
  ]);
  return { snapshot, stats, measured };
};

export async function ModelFilters({ query }: { query: ExplorerQuery }) {
  const { snapshot, stats } = await readModels(query);
  const listed = listedModels(snapshot, stats);
  const { choices } = categoryFilter(snapshot.models, listed, query.category);
  const credits = Boolean(query.credits);
  return (
    <>
      {credits || listed.some((row) => row.now?.credits) ? (
        <CreditsControl selected={credits} />
      ) : null}
      <CategoryControl {...choices} />
    </>
  );
}

export async function ModelTable({ query }: { query: ExplorerQuery }) {
  const { snapshot, stats, measured } = await readModels(query);
  if (snapshot.error && (stats.error || query.credits)) return <Unavailable />;
  const offersKnown = !snapshot.error;
  const { rows: inCategory, choices } = categoryFilter(
    snapshot.models,
    listedModels(snapshot, stats),
    query.category,
  );
  const rows = query.credits
    ? inCategory.filter((row) => row.now?.credits)
    : inCategory;
  if (!rows.length)
    return (
      <EmptyPanel>
        {query.credits
          ? choices.selected
            ? 'No models in this category accept credits right now.'
            : SELLERS_EMPTY.noCredits
          : choices.selected
            ? 'No models in this category.'
            : 'No models on offer, and no requests recorded in this range.'}
      </EmptyPanel>
    );
  const page = pagedRows(
    query,
    'models',
    rows,
    offersKnown && !stats.error,
    SORTS,
  );
  const missing = snapshot.error ? 'offers' : stats.error ? 'usage' : null;
  return (
    <>
      <DataTable
        label="Models"
        columns={COLUMNS}
        sorting={{ query, table: 'models' }}
        rows={page.rows.map((row) =>
          modelEntry(row, snapshot.models, query, {
            offers: offersKnown,
            measured: !stats.error && measured,
          }),
        )}
      />
      <Pager label="Models" view={tablePager(query, 'models', page)} />
      {missing ? (
        <p className="mt-2 text-xs text-dim">
          Source unavailable: {missing} could not be read.
        </p>
      ) : null}
    </>
  );
}

export async function OutputPrices({ query }: { query: ExplorerQuery }) {
  const snapshot = await getDiscovery();
  if (snapshot.error) return <Unavailable />;
  const rows = [...offersByModel(snapshot.sellers).values()]
    .map((offer) => ({ offer, price: offerPrice(offer, 'output') }))
    .filter(
      (row): row is { offer: typeof row.offer; price: number } =>
        row.price !== null,
    )
    .sort((left, right) => right.price - left.price)
    .slice(0, HOME.rows)
    .map(({ offer, price }): RankRow => {
      const { modelId, variant, quantization } = offer;
      return {
        key: modelKey(offer),
        href: modelHref(offer, query.days),
        mark: (
          <ModelLogo
            modelId={modelId}
            view={modelView(snapshot.models, modelId)}
          />
        ),
        title: [modelId, variant, quantization].filter(Boolean).join(' '),
        bars: [{ value: price, tone: 'money' }],
        value: <Price value={price} from={offer.output?.above} />,
      };
    });
  if (!rows.length) return <EmptyPanel>No models on offer.</EmptyPanel>;
  return <RankList rows={rows} />;
}

export async function UnservedModels({ query }: { query: ExplorerQuery }) {
  const { network } = await requestNetwork();
  const [complete, snapshot] = await Promise.all([
    getCompleteDays(query.days, network),
    getDiscovery(),
  ]);
  if (complete.error) return <Unavailable />;
  const rows = summarizeUsage(complete)
    .demand.slice(0, HOME.rows)
    .map(([modelId, requests]): RankRow => ({
      key: modelId,
      href: modelHref(
        { modelId, variant: null, quantization: null },
        query.days,
      ),
      mark: (
        <ModelLogo
          modelId={modelId}
          view={modelView(snapshot.models, modelId)}
        />
      ),
      title: modelId,
      bars: [{ value: requests, tone: 'chart' }],
      value: <Flow figure={countFigure(requests)} />,
    }));
  if (!rows.length)
    return <EmptyPanel>{noUnservedText(complete.days)}</EmptyPanel>;
  return <RankList rows={rows} />;
}
