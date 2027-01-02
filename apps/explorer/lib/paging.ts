import {
  isModelCategory,
  type ModelCategory,
} from '@gyblos/protocol/model-categories';

import { txCursor } from './chain-txs-shape';
import {
  ACTIVITY,
  CATEGORY_FILTER,
  CHAIN_TXS,
  IDENTITY,
  PAGES,
  PAGING,
  RANGE,
  TX_TYPE,
  type ActivityMetric,
  type TxType,
} from './constants';
import { numberedPager } from './pager-view';
import { pageOf, type Page, type TableSort } from './paging-rows';
import { hasRangeAlias, rangeValue, readRange, type RangeDays } from './range';

export {
  pageOf,
  sortedRows,
  type Sortable,
  type Page,
  type TableSort,
} from './paging-rows';
export { numberedPager } from './pager-view';

export type PagedTable = keyof typeof PAGING.params;
export type TablePages = Partial<Record<PagedTable, number>>;
export type SearchSource =
  URLSearchParams | Record<string, string | string[] | undefined>;

export type SortedTable = keyof typeof PAGING.sortParams;
export type TableSorts = Partial<Record<SortedTable, TableSort>>;

export interface ExplorerQuery {
  metric?: ActivityMetric;
  category?: ModelCategory;
  type?: TxType;
  path: string;
  days: RangeDays;
  sorts: TableSorts;
  verified: boolean;
  free: boolean;
  credits?: true;
  before: string | null;
  pages: TablePages;
}

export interface QueryChange {
  days?: RangeDays;
  metric?: ActivityMetric;
  category?: ModelCategory | null;
  type?: TxType | null;
  sorts?: Partial<Record<SortedTable, TableSort | null>>;
  verified?: boolean;
  free?: boolean;
  credits?: boolean;
  before?: string | null;
  pages?: TablePages;
}

export interface PagerView {
  rows: string | null;
  page: number;
  pages: number;
  hrefs: Record<number, string>;
  previousLabel: string;
  nextLabel: string;
}

const isPagedTable = (key: string): key is PagedTable =>
  Object.hasOwn(PAGING.params, key);
const PAGED_TABLES = Object.keys(PAGING.params).filter(isPagedTable);
const SORTED_TABLES = Object.keys(PAGING.sortParams) as SortedTable[];

function parseSort(table: SortedTable, value: unknown): TableSort | undefined {
  if (typeof value !== 'string') return undefined;
  const desc = value.startsWith(PAGING.descendingPrefix);
  const key = desc ? value.slice(PAGING.descendingPrefix.length) : value;
  const keys: readonly string[] = PAGING.sortKeys[table];
  return keys.includes(key) ? { key, desc } : undefined;
}
const sortText = (sort: TableSort) =>
  `${sort.desc ? PAGING.descendingPrefix : ''}${sort.key}`;

const MOVED_PARAMS: Readonly<Record<string, string>> = {
  [PAGING.params.sellers]: PAGES.sellers,
  [PAGING.params.offline]: PAGES.sellers,
  [PAGING.params.models]: PAGES.models,
  [PAGING.params.transactions]: PAGES.transactions,
  [PAGING.sortParams.sellers]: PAGES.sellers,
  [PAGING.sortParams.offline]: PAGES.sellers,
  [PAGING.sortParams.models]: PAGES.models,
  modelsRange: PAGES.models,
  usageRange: PAGES.stats,
  paymentsRange: PAGES.stats,
  [CHAIN_TXS.param]: PAGES.transactions,
};

export function movedHomeHref(source: SearchSource): string | null {
  const search = new URLSearchParams();
  const entries =
    source instanceof URLSearchParams ? [...source] : Object.entries(source);
  for (const [name, value] of entries)
    for (const item of [value ?? []].flat()) search.append(name, item);
  const moved = Object.keys(MOVED_PARAMS).find((name) => search.has(name));
  return moved ? `${MOVED_PARAMS[moved]}?${search.toString()}` : null;
}
const PAGE = new RegExp(`^[1-9]\\d{0,${PAGING.maxPageDigits - 1}}$`);

export function parsePage(value: unknown): number {
  return typeof value === 'string' && PAGE.test(value) ? Number(value) : 1;
}

function readParam(source: SearchSource, name: string): unknown {
  if (!(source instanceof URLSearchParams)) return source[name];
  const values = source.getAll(name);
  return values.length === 1 ? values[0] : undefined;
}

export function readQuery(source: SearchSource, path = '/'): ExplorerQuery {
  const read = (name: string) => readParam(source, name);
  const pages: TablePages = {};
  for (const table of PAGED_TABLES) {
    const page = parsePage(read(PAGING.params[table]));
    if (page > 1) pages[table] = page;
  }
  const sorts: TableSorts = {};
  for (const table of SORTED_TABLES) {
    const sort = parseSort(table, read(PAGING.sortParams[table]));
    if (sort) sorts[table] = sort;
  }
  const metric =
    path === PAGES.network
      ? ACTIVITY.metrics.find((name) => name === read(ACTIVITY.metricParam))
      : undefined;
  const category =
    path === PAGES.models ? read(CATEGORY_FILTER.param) : undefined;
  const type =
    path === PAGES.transactions
      ? TX_TYPE.values.find((value) => value === read(TX_TYPE.param))
      : undefined;
  const on = (param: string) => read(param) === IDENTITY.verifiedValue;
  const verified = on(IDENTITY.verifiedParam);
  const free = !verified && on(IDENTITY.freeParam);
  const credits =
    on(IDENTITY.creditsParam) &&
    (path === PAGES.models || (path === PAGES.sellers && !verified && !free));
  return {
    ...(metric ? { metric } : {}),
    ...(isModelCategory(category) ? { category } : {}),
    ...(type ? { type } : {}),
    path,
    days: readRange(read),
    sorts,
    verified,
    free,
    ...(credits ? { credits } : {}),
    before: txCursor(read(CHAIN_TXS.param)),
    pages,
  };
}

function setTables(
  params: URLSearchParams,
  pages: TablePages,
  sorts: Partial<Record<SortedTable, TableSort | null>>,
) {
  for (const table of PAGED_TABLES) {
    const page = pages[table] ?? 1;
    if (page > 1) params.set(PAGING.params[table], String(page));
  }
  for (const table of SORTED_TABLES) {
    const sort = sorts[table];
    if (sort) params.set(PAGING.sortParams[table], sortText(sort));
  }
}

export function queryHref(
  query: ExplorerQuery,
  change: QueryChange = {},
): string {
  const next = { ...query, ...change };
  const before = change.before === undefined ? query.before : change.before;
  const pages = { ...query.pages, ...change.pages };
  if (change.before === null && !change.pages?.transactions)
    delete pages.transactions;
  const params = new URLSearchParams();
  if (next.metric && next.metric !== ACTIVITY.metrics[0])
    params.set(ACTIVITY.metricParam, next.metric);
  if (next.category) params.set(CATEGORY_FILTER.param, next.category);
  if (next.type) params.set(TX_TYPE.param, next.type);
  if (next.days !== RANGE.defaultDays)
    params.set(RANGE.param, rangeValue(next.days));
  if (next.verified) params.set(IDENTITY.verifiedParam, IDENTITY.verifiedValue);
  else if (next.free) params.set(IDENTITY.freeParam, IDENTITY.verifiedValue);
  if (next.credits) params.set(IDENTITY.creditsParam, IDENTITY.verifiedValue);
  if (before) params.set(CHAIN_TXS.param, before);
  setTables(params, pages, { ...query.sorts, ...change.sorts });
  const search = params.toString();
  return search ? `${query.path}?${search}` : query.path;
}

export function canonicalPageHref(
  source: SearchSource,
  path = '/',
): string | null {
  const query = readQuery(source, path);
  const present = (name: string) => readParam(source, name) !== undefined;
  const dropped =
    hasRangeAlias((param) => readParam(source, param)) ||
    (path === PAGES.models &&
      present(CATEGORY_FILTER.param) &&
      query.category === undefined) ||
    (path === PAGES.transactions &&
      present(TX_TYPE.param) &&
      query.type === undefined) ||
    PAGED_TABLES.some(
      (table) =>
        present(PAGING.params[table]) && query.pages[table] === undefined,
    ) ||
    SORTED_TABLES.some(
      (table) =>
        present(PAGING.sortParams[table]) && query.sorts[table] === undefined,
    );
  return dropped ? queryHref(query) : null;
}

export function sortHref(
  query: ExplorerQuery,
  table: SortedTable,
  key: string,
  ascendingFirst = false,
): string {
  const current = query.sorts[table];
  const next =
    current?.key !== key
      ? { key, desc: !ascendingFirst }
      : current.desc !== ascendingFirst
        ? { key, desc: ascendingFirst }
        : null;
  return `${queryHref(query, { sorts: { [table]: next }, pages: { [table]: 1 } })}#${PAGING.anchors[table]}`;
}

export function directoryHref(
  path: typeof PAGES.models | typeof PAGES.sellers,
  query: ExplorerQuery,
) {
  return queryHref(readQuery({}, path), { days: query.days });
}

const firstPage = (search: string, path: string): ExplorerQuery => ({
  ...readQuery(new URLSearchParams(search), path),
  before: null,
  pages: {},
});

export const rangeHref = (search: string, days: RangeDays, path = '/') =>
  queryHref(firstPage(search, path), { days });

export const categoryHref = (search: string, category: ModelCategory | null) =>
  queryHref(firstPage(search, PAGES.models), { category });

export const creditsHref = (search: string, credits: boolean) =>
  queryHref(firstPage(search, PAGES.models), { credits });

export const typeHref = (search: string, type: TxType | null) =>
  queryHref(firstPage(search, PAGES.transactions), { type });

export type SellerFilter = (typeof IDENTITY.filters)[number];

export const sellerFilterHref = (search: string, filter: SellerFilter) =>
  queryHref(firstPage(search, PAGES.sellers), {
    verified: filter === 'verified',
    free: filter === 'free',
    credits: filter === 'credits',
  });

export function tablePage<T>(
  query: ExplorerQuery,
  table: PagedTable,
  rows: readonly T[],
): Page<T> {
  return pageOf(rows, query.pages[table] ?? 1);
}

export function pageRedirect(
  query: ExplorerQuery,
  table: PagedTable,
  page: Page<unknown>,
  complete = true,
): string | null {
  return !complete || page.requested === page.page
    ? null
    : queryHref(query, { pages: { [table]: page.page } });
}

const anchored = (href: string, table: PagedTable) =>
  `${href}#${PAGING.anchors[table]}`;

export function tablePager(
  query: ExplorerQuery,
  table: PagedTable,
  page: Page<unknown>,
): PagerView {
  return numberedPager(page, (target) =>
    anchored(queryHref(query, { pages: { [table]: target } }), table),
  );
}

export function txPager(query: ExplorerQuery, page: Page<unknown>): PagerView {
  const table = PAGING.cursorTable;
  return {
    ...numberedPager(page, (target) =>
      anchored(
        queryHref(query, { before: null, pages: { [table]: target } }),
        table,
      ),
    ),
    previousLabel: 'Newer',
    nextLabel: 'Older',
  };
}
