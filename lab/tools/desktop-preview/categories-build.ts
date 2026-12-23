import { replaceBetween, replaceEach } from './brand-replace';

const CATALOG_STATE = `import {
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
    \`\${model.name} \${model.family}\`
      .toLowerCase()
      .includes(search.trim().toLowerCase()) &&
    (!filter.freeOnly || model.free) &&
    filter.categories.every((category) => model.categories.includes(category))
  );
}
`;

const MODEL_CATEGORIES_BY_ID = [
  ['EVERYDAY', 'QWEN3_30B_A3B', "['general', 'coding', 'agentic']"],
  ['REASONING', 'GPT_OSS_20B', "['reasoning']"],
  ['WRITING', 'LLAMA_3_3_70B', "['general']"],
  ['EVERYDAY', 'GEMMA_4_26B', "['general']"],
  ['CODING', 'DEEPSEEK_V4_1_FLASH', "['coding', 'agentic']"],
] as const;

export function categorizedConstants(source: string) {
  let next = replaceBetween(
    source,
    'export const MODEL_CATEGORY = {',
    'export const MODELS: [',
    `export const MODEL_FILTER = {
  ALL: { categories: [], freeOnly: false },
  FREE: { categories: [], freeOnly: true },
} as const;

`,
  );
  for (const [category, model, categories] of MODEL_CATEGORIES_BY_ID) {
    const pattern = new RegExp(
      `(catalogId: MODEL_IDS\\.${model},[\\s\\S]*?)category: MODEL_CATEGORY\\.${category},`,
    );
    if (!pattern.test(next)) throw new Error('Missing category hook ' + model);
    next = next.replace(pattern, `$1categories: ${categories},`);
  }
  return next;
}

const CATEGORY_REWRITES: Record<string, (source: string) => string> = {
  '/src/ui/model-types.ts': (source) =>
    replaceEach(
      source.replace(
        / {2}category: \(typeof import.*;\n/,
        '  category: CATEGORY;\n',
      ),
      [
        [
          '  category: CATEGORY;\n',
          '  categories: readonly ModelCategory[];\n',
        ],
        [
          "import type { CatalogModelId } from '@gyblos/protocol/constants';\n",
          "import type { CatalogModelId } from '@gyblos/protocol/constants';\nimport type { ModelCategory } from '@gyblos/protocol/model-categories';\n",
        ],
      ],
    ),
  '/src/ui/catalog-state.ts': (source) =>
    CATALOG_STATE + source.slice(source.indexOf('export {\n')),
  '/src/ui/announced-models.ts': (source) =>
    replaceEach(source, [
      ['import { MODEL_CATEGORY, MODEL_SOURCE }', 'import { MODEL_SOURCE }'],
      ['category: MODEL_CATEGORY.EVERYDAY,', 'categories: [],'],
    ]),
};

export function categorize(source: string, id: string, desktop: string) {
  const base = desktop.replaceAll('\\', '/').replace(/\/$/, '');
  const target = id.replaceAll('\\', '/');
  return target.startsWith(base)
    ? CATEGORY_REWRITES[target.slice(base.length)]?.(
        source.replaceAll('\r\n', '\n'),
      )
    : undefined;
}
