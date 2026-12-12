// Filters the single illustrative catalog for both its list and empty state.
// No discovery, provider availability check or inference call is made.
import {
  sortedCategories,
  type ModelCategory,
} from '@gyblos/protocol/model-categories';

import type { CatalogModel } from './model-types';

export type ModelFilter = {
  categories: readonly ModelCategory[];
  freeOnly: boolean;
};
export function catalogCategories(models: readonly CatalogModel[]) {
  return sortedCategories(models.flatMap((model) => model.categories));
}
export function categoryLabel(category: ModelCategory) {
  return (
    category.charAt(0).toUpperCase() + category.slice(1).replaceAll('-', ' ')
  );
}
export function matchesCatalog(
  model: CatalogModel,
  search: string,
  filter: ModelFilter,
): boolean {
  return (
    `${model.name} ${model.family}`
      .toLowerCase()
      .includes(search.trim().toLowerCase()) &&
    (!filter.freeOnly || model.free) &&
    filter.categories.every((category) => model.categories.includes(category))
  );
}
export {
  BILLING_TABS,
  MAIN_NAV,
  MODEL_FILTER,
  MODELS,
  UI_VIEW,
} from './constants';
