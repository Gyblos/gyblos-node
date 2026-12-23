import { readFileSync } from 'node:fs';

import { replaceBetween, replaceEach } from './brand-replace';

const view = (name: string) =>
  readFileSync(new URL(`./views/${name}.tsx.preview`, import.meta.url), 'utf8');

const FILTER_ICONS: [string, string][] = [
  [
    'label="Model filter"',
    'label="Model filter" panelClassName="preview-category-menu"',
  ],
  [
    'label="All models"',
    'label="All models" leading={<Stack size={16} aria-hidden="true" />}',
  ],
  [
    'label="Free"',
    'label="Free" leading={<Gift size={16} aria-hidden="true" />}',
  ],
  [
    'label={categoryLabel(category)}',
    'label={categoryLabel(category)} leading={categoryIcon(category)}',
  ],
];

const IMPORTS = `import { CaretRight, Check, PushPin, Shuffle } from './Icons';
import { catalogCategories, categoryLabel, matchesCatalog, type ModelFilter } from './catalog-state';
import { usdPerMtok } from './model-price';
import { PREVIEW_MONEY_COPY } from '../../../../lab/tools/desktop-preview/money-messages';
import { BUTTON_VARIANT, UI_VIEW, CONTEXT_FILTER, MODEL_FILTER, MODELS } from './constants';
import { ChoiceMenu } from './Management';
import { contextFilters } from './context-filters';
import { Dropdown } from './Dropdown';
import { HISTORY } from './history-constants';
import { Pagination } from './Pagination';
import { Button, IconButton, List, MenuItem } from './UI';
import { ModelMark } from './ModelMark';
import { chatModelFamily } from './model-mark';
import { FormActions } from './Form';
import { MotionPresence } from './Motion';
`;

// Preview-only Models screen: one synthetic row per model with its seller detail dialog.
export function previewModels(source: string): string {
  const screen = replaceEach(source, [
    ["import { CatalogOffers } from './CatalogOffers';\n", ''],
    [
      'const [network, setNetwork] = useState(false)',
      "const [filter, setFilter] = useState<ModelFilter>(MODEL_FILTER.ALL);\n  const [network, setNetwork] = useState(() => new URLSearchParams(location.search).get('review') === 'network')",
    ],
  ]);
  return (
    IMPORTS +
    replaceBetween(
      screen,
      '      <CatalogOffers',
      '      {network && (',
      '      <PreviewCatalog query={query} filter={filter} selected={selected} canSelect onSelect={onSelect} setFilter={setFilter} clearSearch={() => setQuery("")} />\n',
    ) +
    replaceEach(view('CatalogFilter'), FILTER_ICONS) +
    view('ModelRow')
  );
}
