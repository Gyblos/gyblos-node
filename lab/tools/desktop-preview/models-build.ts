import { readFileSync } from 'node:fs';

import { replaceEach, replaceOnce } from './brand-replace';

// Preview-only Models screen: one synthetic row per model with its seller detail dialog.
export function previewModels(source: string): string {
  const filterStart = source.indexOf('function CatalogFilter({');
  if (filterStart < 0) throw new Error('Missing model filter review hook');
  const categorized = replaceEach(source.slice(0, filterStart), [
    ['import { Globe } from', 'import { Check, Globe } from'],
    [
      'import { matchesCatalog, type ModelFilter }',
      'import { catalogCategories, categoryLabel, matchesCatalog, type ModelFilter }',
    ],
    [
      "import { ChoiceMenu } from './Management';",
      "import { Dropdown } from './Dropdown';",
    ],
    [
      'import { PagePanel, SearchField }',
      'import { MenuItem, PagePanel, SearchField }',
    ],
  ]);
  const filterView = readFileSync(
    new URL('./views/CatalogFilter.tsx.preview', import.meta.url),
    'utf8',
  );
  const models = replaceOnce(
    categorized + filterView,
    'const [network, setNetwork] = useState(false)',
    "const [network, setNetwork] = useState(() => new URLSearchParams(location.search).get('review') === 'network')",
  );
  const listStart = models.indexOf('      <CatalogOffers');
  const listEnd = models.indexOf('      {network && (', listStart);
  if (listStart < 0 || listEnd < 0)
    throw new Error('Missing model catalog review hook');
  const catalog =
    models.slice(0, listStart).replace(/<CatalogFilter\s[^>]*\/>/, '') +
    '      <PreviewCatalog query={query} filter={filter} selected={selected} canSelect onSelect={onSelect} setFilter={setFilter} clearSearch={() => setQuery("")} />\n' +
    models.slice(listEnd);
  return (
    "import { CaretRight, PushPin, Shuffle } from '@phosphor-icons/react';\nimport { usdPerMtok } from './model-price';\nimport { PREVIEW_MONEY_COPY } from '../../../../lab/tools/desktop-preview/money-messages';\nimport { BUTTON_VARIANT, UI_VIEW, CONTEXT_FILTER, MODELS } from './constants';\nimport { ChoiceMenu } from './Management';\nimport { contextFilters } from './context-filters';\nimport { HISTORY } from './history-constants';\nimport { Pagination } from './Pagination';\nimport { Button, IconButton, List } from './UI';\nimport { ModelMark } from './ModelMark';\nimport { chatModelFamily } from './model-mark';\nimport { FormActions } from './Form';\nimport { MotionPresence } from './Motion';\n" +
    catalog
      .replace(
        'label="Model filter"',
        'label="Model filter" panelClassName="preview-category-menu"',
      )
      .replace(
        'label="All models"',
        'label="All models" leading={<Stack size={16} aria-hidden="true" />}',
      )
      .replace(
        'label="Free"',
        'label="Free" leading={<Gift size={16} aria-hidden="true" />}',
      )
      .replace(
        'label={categoryLabel(category)}',
        'label={categoryLabel(category)} leading={categoryIcon(category)}',
      ) +
    readFileSync(
      new URL('./views/ModelRow.tsx.preview', import.meta.url),
      'utf8',
    )
  );
}
