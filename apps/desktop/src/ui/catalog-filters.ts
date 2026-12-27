import { CONTEXT_FILTER } from './constants';
import { contextFilters } from './context-filters';
import { publisherName } from './model-menu-groups';
import { modelTitle } from './model-title';
import type { CatalogModel } from './model-types';

export const ALL_LABS = 'All labs';
export const ALL_VARIANTS = 'All variants';
export const COMPARE_LIMIT = 3;
export const CATALOG_SORT = {
  OFFERS: 'Most offers',
  CHEAPEST: 'Lowest price',
  PRICIEST: 'Highest price',
  NAME: 'Name',
  NAME_REVERSED: 'Name Z–A',
} as const;
export type CatalogSort = (typeof CATALOG_SORT)[keyof typeof CATALOG_SORT];
const REVERSED = {
  [CATALOG_SORT.NAME]: CATALOG_SORT.NAME_REVERSED,
  [CATALOG_SORT.CHEAPEST]: CATALOG_SORT.PRICIEST,
} as const;

export type CatalogFilters = {
  query: string;
  free: boolean;
  favorites: boolean;
  lab: string;
  variant: string;
  context: string;
  sort: CatalogSort;
};
export const EVERY_MODEL: CatalogFilters = {
  query: '',
  free: false,
  favorites: false,
  lab: ALL_LABS,
  variant: ALL_VARIANTS,
  context: CONTEXT_FILTER.ANY,
  sort: CATALOG_SORT.OFFERS,
};
export type CatalogGroup = {
  name: string;
  offers: readonly [CatalogModel, ...CatalogModel[]];
};

export function nextSort(current: CatalogSort, column: keyof typeof REVERSED) {
  return current === column ? REVERSED[column] : column;
}

export function toggleCompared(names: readonly string[], name: string) {
  if (names.includes(name)) return names.filter((item) => item !== name);
  return names.length < COMPARE_LIMIT ? [...names, name] : names;
}

export function catalogOptions(models: readonly CatalogModel[]) {
  return {
    labs: [ALL_LABS, ...new Set(models.map(publisherName))],
    variants: [
      ALL_VARIANTS,
      ...new Set(models.flatMap(({ variant }) => (variant ? [variant] : []))),
    ],
    contexts: contextFilters(models.map((model) => model.contextTokens)),
  };
}

function matches(model: CatalogModel, filters: CatalogFilters) {
  return (
    `${model.name} ${modelTitle(model.name)} ${model.family}`
      .toLowerCase()
      .includes(filters.query.trim().toLowerCase()) &&
    (!filters.free || model.free) &&
    (filters.lab === ALL_LABS || publisherName(model) === filters.lab) &&
    (filters.variant === ALL_VARIANTS || model.variant === filters.variant)
  );
}

export const offerCount = ({ offers }: CatalogGroup) =>
  offers.reduce((sum, offer) => sum + offer.providers, 0);

function compare(sort: CatalogSort, left: CatalogGroup, right: CatalogGroup) {
  const cheapest = ({ offers }: CatalogGroup) =>
    Math.min(...offers.map(({ input }) => input));
  switch (sort) {
    case CATALOG_SORT.NAME:
      return left.name.localeCompare(right.name);
    case CATALOG_SORT.NAME_REVERSED:
      return right.name.localeCompare(left.name);
    case CATALOG_SORT.CHEAPEST:
      return cheapest(left) - cheapest(right);
    case CATALOG_SORT.PRICIEST:
      return cheapest(right) - cheapest(left);
    case CATALOG_SORT.OFFERS:
      return offerCount(right) - offerCount(left);
  }
}

export function sellerOffers(
  groups: readonly CatalogGroup[],
  models: readonly CatalogModel[],
  name: string,
): readonly CatalogModel[] {
  return (
    groups.find((group) => group.name === name)?.offers ??
    models.filter((model) => model.name === name)
  );
}

export function catalogGroups(
  models: readonly CatalogModel[],
  filters: CatalogFilters,
  favorites: ReadonlySet<string>,
): readonly CatalogGroup[] {
  const least =
    catalogOptions(models).contexts.find(
      ({ label }) => label === filters.context,
    )?.tokens ?? 0;
  const groups = new Map<string, [CatalogModel, ...CatalogModel[]]>();
  for (const model of models) {
    if (
      !matches(model, filters) ||
      (model.contextTokens ?? 0) < least ||
      (filters.favorites && !favorites.has(model.name))
    )
      continue;
    const offers = groups.get(model.name);
    if (offers) offers.push(model);
    else groups.set(model.name, [model]);
  }
  return [...groups]
    .map(([name, offers]) => ({ name, offers }))
    .sort((left, right) => compare(filters.sort, left, right));
}
