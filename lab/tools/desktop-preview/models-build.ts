import { readFileSync } from 'node:fs';

import { replaceOnce } from './brand-replace';

// Preview-only Models screen: one synthetic row per model with its seller detail dialog.
export function previewModels(source: string): string {
  const models = replaceOnce(
    source,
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
    "import { CaretRight, PushPin, Shuffle } from '@phosphor-icons/react';\nimport { usdPerMtok } from './model-price';\nimport { ChoiceMenu } from './Management';\nimport { usePreviewBalance, useSpending, previewRates, comparableMedian, DetailSummary, feeLabel, Notice, PREVIEW_COPY, previewSetting, READY_SELLER_MODES, Savings, SELLER_MODES, Tag, TONE, type SellerMode } from './PreviewKit';\nimport { BUTTON_VARIANT, UI_VIEW, CONTEXT_FILTER, MODELS } from './constants';\nimport { contextFilters } from './context-filters';\nimport { HISTORY } from './history-constants';\nimport { Pagination } from './Pagination';\nimport { Button, IconButton, List } from './UI';\nimport { ModelMark } from './ModelMark';\nimport { chatModelFamily } from './model-mark';\nimport { FormActions } from './Form';\nimport { MotionPresence } from './Motion';\n" +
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
