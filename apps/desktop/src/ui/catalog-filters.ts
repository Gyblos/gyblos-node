import { useState } from 'react';

import { CONTEXT_FILTER } from './constants';
import { contextFilters } from './context-filters';
import type { CatalogModel } from './model-types';

const ALL_VARIANTS = 'All variants';
const MODEL_SORT = ['Most offers', 'Lowest price', 'Name'] as const;
export function useCatalogFilters(models: readonly CatalogModel[]) {
  const [variant, setVariant] = useState(ALL_VARIANTS);
  const [context, setContext] = useState<string>(CONTEXT_FILTER.ANY);
  const [sort, setSort] = useState<(typeof MODEL_SORT)[number]>(MODEL_SORT[0]);
  const variants = [
    ALL_VARIANTS,
    ...new Set(
      models.flatMap((model) => (model.variant ? [model.variant] : [])),
    ),
  ];
  const contexts = contextFilters(models.map((model) => model.contextTokens));
  const selected = contexts.find((option) => option.label === context);
  const filtered = models.filter(
    (model) =>
      (variant === ALL_VARIANTS || model.variant === variant) &&
      (model.contextTokens ?? 0) >= (selected?.tokens ?? 0),
  );
  const groups = new Map<string, CatalogModel[]>();
  for (const model of filtered) {
    const rows = groups.get(model.name) ?? [];
    rows.push(model);
    groups.set(model.name, rows);
  }
  const ordered = [...groups].sort(([name, left], [other, right]) => {
    if (sort === MODEL_SORT[2]) return name.localeCompare(other);
    if (sort === MODEL_SORT[1])
      return (
        Math.min(...left.map((row) => row.input)) -
        Math.min(...right.map((row) => row.input))
      );
    return (
      right.reduce((sum, row) => sum + row.providers, 0) -
      left.reduce((sum, row) => sum + row.providers, 0)
    );
  });
  return {
    groups,
    ordered,
    variant,
    variants,
    setVariant,
    context: selected ? context : CONTEXT_FILTER.ANY,
    contexts: contexts.map((option) => option.label),
    setContext,
    sort,
    sorts: MODEL_SORT,
    setSort,
  };
}
