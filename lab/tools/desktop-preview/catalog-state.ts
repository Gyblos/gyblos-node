import type { CatalogModel } from '@gyblos/desktop/model-types';
import {
  sortedCategories,
  type ModelCategory,
} from '@gyblos/protocol/model-categories';

type Categorized = Pick<CatalogModel, 'name' | 'family' | 'free'> & {
  categories: readonly ModelCategory[];
};
export type ModelFilter = {
  categories: readonly ModelCategory[];
  freeOnly: boolean;
};
export function catalogCategories(
  models: readonly Pick<Categorized, 'categories'>[],
) {
  return sortedCategories(models.flatMap((model) => model.categories));
}
export function categoryLabel(category: ModelCategory) {
  return (
    category.charAt(0).toUpperCase() + category.slice(1).replaceAll('-', ' ')
  );
}
export function matchesCatalog(
  model: Categorized,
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
