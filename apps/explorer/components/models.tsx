import { getCompleteDays, getWindowModels } from '../lib/collector';
import type { ModelStat } from '../lib/collector-shape';
import { HOME } from '../lib/constants';
import type { DiscoverySnapshot } from '../lib/discovery';
import { getDiscovery } from '../lib/discovery-render';
import { countFigure } from '../lib/figures';
import { count } from '../lib/format';
import {
  categoryFilter,
  modelView,
  type CatalogModels,
} from '../lib/model-catalog';
import {
  modelFigures,
  modelRows,
  offerPrice,
  type ModelRow,
} from '../lib/model-table';
import { modelHref, modelKey, summarizeOffers } from '../lib/offers';
import { tablePager, type ExplorerQuery } from '../lib/paging';
import { requestNetwork } from '../lib/request-network';
import { requestWindow } from '../lib/request-window';
import { summarizeUsage } from '../lib/usage';
import { Flow } from './board/animated-number';
import type { SidesFigure } from './board/constants';
import { Sides } from './board/figure-strip';
import { RankList, type RankRow } from './board/rank-list';
import { CategoryControl } from './category-control';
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
  input: ({ now }: ModelRow) => now?.minInput,
  output: ({ now }: ModelRow) => now?.minOutput,
  context: ({ now }: ModelRow) => now?.context,
};

const NO_REQUESTS: SidesFigure = { single: { value: 0, kind: 'count' } };

export const sellersText = (sellers: number) =>
  `${count(sellers)} ${sellers === 1 ? 'seller' : 'sellers'}`;

const fullName = (model: ModelRow) =>
  [model.modelId, model.variant, model.quantization].filter(Boolean).join(' ');

function modelEntry(
  row: ModelRow,
  models: Readonly<CatalogModels>,
  query: ExplorerQuery,
  known: { offers: boolean; stats: boolean },
): EntryRow {
  const { modelId, now } = row;
  const figures = modelFigures(row);
  const prices = {
    input: offerPrice(now, 'input'),
    output: offerPrice(now, 'output'),
  };
  return {
    key: modelKey(row),
    href: modelHref(row, query.days),
    cells: [
      <ModelName key="model" {...row} days={query.days} models={models} />,
      now ? count(now.sellers) : known.offers ? 0 : NONE,
      ...priceCells(prices),
      now ? count(now.context) : NONE,
      <Sides
        key="requests"
        value={figures.requests ?? (known.stats ? NO_REQUESTS : null)}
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
        ? `${sellersText(now.sellers)} · ${contextText(now.context)}`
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
    snapshot.error ? new Map() : summarizeOffers(snapshot).models,
    stats.error ? [] : stats.models,
  );

const readModels = async (query: ExplorerQuery) => {
  const [snapshot, { window }, { network }] = await Promise.all([
    getDiscovery(),
    requestWindow(query.days),
    requestNetwork(),
  ]);
  return { snapshot, stats: await getWindowModels(window, network) };
};

export async function ModelCategoryFilter({ query }: { query: ExplorerQuery }) {
  const { snapshot, stats } = await readModels(query);
  const { choices } = categoryFilter(
    snapshot.models,
    listedModels(snapshot, stats),
    query.category,
  );
  return <CategoryControl {...choices} />;
}

export async function ModelTable({ query }: { query: ExplorerQuery }) {
  const { snapshot, stats } = await readModels(query);
  if (snapshot.error && stats.error) return <Unavailable />;
  const offersKnown = !snapshot.error;
  const { rows, choices } = categoryFilter(
    snapshot.models,
    listedModels(snapshot, stats),
    query.category,
  );
  if (!rows.length)
    return (
      <EmptyPanel>
        {choices.selected
          ? 'No models in this category.'
          : 'No models on offer, and none served in this range.'}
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
            stats: !stats.error,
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
  const rows = [...summarizeOffers(snapshot).models.values()]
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
        value: <Price value={price} />,
      };
    });
  if (!rows.length) return <EmptyPanel>No models on offer.</EmptyPanel>;
  return <RankList rows={rows} />;
}

export async function UnservedModels({ query }: { query: ExplorerQuery }) {
  const { network } = await requestNetwork();
  const [complete, snapshot] = await Promise.all([
    getCompleteDays(query.days, false, network),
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
    return <EmptyPanel>Every request found a seller.</EmptyPanel>;
  return <RankList rows={rows} />;
}
