import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const preview = new URL('../../lab/tools/desktop-preview/', import.meta.url);
const source = (path: string) => readFile(new URL(path, preview), 'utf8');

void test('welcome keeps the intended route through wallet setup', async () => {
  const kit = await source('views/PreviewKit.tsx.preview');
  assert.ok(
    ['Start chatting', 'Explore models', 'Connect an agent'].every((label) =>
      kit.includes(label),
    ),
  );
  assert.ok((await source('brand-build.ts')).includes('navigate(destination)'));
});

void test('catalog pairs rates and stops unavailable selections', async () => {
  const row = await source('views/ModelRow.tsx.preview');
  assert.ok(row.includes('usdPerMtok(cheapest.output)'));
  assert.ok(row.includes('!blocked') && row.includes('Show free models'));
});

void test('chat keeps a selected preview model in the composer options', async () => {
  const funds = await source('funds-build.ts');
  assert.ok(
    funds.includes('model={effectiveModel}') &&
      funds.includes('model.id === item.id'),
  );
});

void test('agent setup precedes keys and separates checking from setup', async () => {
  const keys = await source('views/UsdcApiKeys.tsx.preview');
  assert.ok(
    keys.indexOf('id="preview-tools-heading"') < keys.indexOf('<h2>API keys'),
  );
  assert.ok(
    keys.includes('Connection verified') && keys.includes('Retry check'),
  );
  assert.ok(keys.includes('choose(created.id)'));
});

void test('starting the simulated service refreshes the chat session and response model', async () => {
  const build = await source('brand-build.ts');
  assert.ok(build.includes('refreshSession={x402.refresh}'));
  const keys = await source('views/UsdcApiKeys.tsx.preview');
  assert.ok(keys.includes('await refreshSession()'));
});

void test('preview sends and displays the effective free fallback when funds run out', async () => {
  const funds = await source('funds-build.ts');
  assert.ok(funds.includes('previewFunds.fallback && previewFunds.free'));
  assert.ok(funds.includes('model={effectiveModel}'));
  assert.ok(funds.includes('composerModel: effectiveModel'));
});

void test('preview rows display every supplied category and share the desktop filter', async () => {
  const row = await source('views/ModelRow.tsx.preview');
  assert.ok(row.includes('model.categories.map'));
  assert.ok(row.includes('<CatalogFilter models='));
  assert.doesNotMatch(row, /PREVIEW_CATEGORIES|MODEL_CATEGORY\./);
});

void test('each protocol category has a named icon in the compact catalog and filter', async () => {
  const { MODEL_CATEGORIES } = await import('@gyblos/protocol/constants');
  const row = await source('views/ModelRow.tsx.preview');
  const icons = row.split('const CATEGORY_ICONS = {')[1]?.split('}')[0] ?? '';
  for (const category of MODEL_CATEGORIES)
    assert.ok(icons.includes("'" + category + "':"), category);
  assert.ok(row.includes('aria-label={label}'));
  assert.ok(
    (await source('models-build.ts')).includes(
      'leading={categoryIcon(category)}',
    ),
  );
  assert.ok(
    (await source('preview.css')).includes(
      '.preview-category-menu .dropdown-content',
    ),
  );
});

void test('model columns align with named headers and category hints explain each use', async () => {
  const { MODEL_CATEGORIES } = await import('@gyblos/protocol/constants');
  const row = await source('views/ModelRow.tsx.preview');
  for (const header of [
    'Model',
    'Categories',
    'Performance',
    'Routing',
    'Input / output',
  ])
    assert.ok(row.includes('>' + header + '<'), header);
  const hints = row.split('const CATEGORY_HINTS = {')[1]?.split('}')[0] ?? '';
  for (const category of MODEL_CATEGORIES)
    assert.ok(hints.includes("'" + category + "':"), category);
  assert.ok(row.includes('CATEGORY_HINTS[category]'));
  assert.ok(row.includes('aria-describedby={tip.id}'));
  assert.ok(row.includes('onFocus={tip.reset}'));
});

void test('the preview footer keeps network status left and groups wallet controls on the right', async () => {
  const css = await source('preview.css');
  assert.match(css, /\.preview-status-end\s*\{[^}]*margin-inline-start: auto/);
});

void test('model pagination keeps the row count beside its controls', async () => {
  assert.match(
    await source('preview.css'),
    /\[aria-label='Model catalog pagination'\]\s*\.ui-pagination-summary\s*\{[^}]*margin-inline-end: 0/,
  );
});

void test('catalog headers use the list surface and a quiet divider', async () => {
  const css = await source('preview.css');
  const header =
    css.split('.desktop-frame .preview-model-columns {')[1]?.split('}')[0] ??
    '';
  assert.ok(header.includes('border-bottom: 1px solid var(--line)'));
  assert.doesNotMatch(header, /background/);
});

void test('the free shortcut preserves categories and the detail quotes the active seller', async () => {
  const row = await source('views/ModelRow.tsx.preview');
  assert.ok(row.includes('aria-pressed={filter.freeOnly}'));
  assert.ok(row.includes('...filter, freeOnly: !filter.freeOnly'));
  assert.ok(row.includes('usdPerMtok(active.output)'));
});

void test('a pending unpaid choice keeps the active selection and offers a concrete next step', async () => {
  const funds = await source('funds-build.ts');
  assert.ok(funds.includes('pendingFunds.blocked'));
  assert.ok(funds.includes('choose(alternative)'));
  assert.ok(funds.includes('No free alternative is available'));
  assert.ok(funds.includes('free={effectiveModel.free}'));
});

void test('configured agents can retry a check without writing their configuration again', async () => {
  const keys = await source('views/UsdcApiKeys.tsx.preview');
  assert.ok(keys.includes('guideKey && !connection?.path'));
  assert.ok(keys.includes('Your configuration is saved'));
  assert.ok(
    keys.includes('<strong role="status">Connection verified</strong>'),
  );
});

void test('a single demo offer can open the insufficient funds review without unlocking signed offers', async () => {
  const picker = await source('views/ModelDropdown.tsx.preview');
  assert.ok(
    picker.includes(
      'needsFunds(list) && !selected && !several && !first.offerId',
    ),
  );
  assert.ok(picker.includes('&& !reviewFunds'));
  assert.ok(picker.includes('Needs funds · Review options'));
});

void test('a funded preview still enforces account and rate limits before fallback', async () => {
  const { offerRestriction } =
    await import('../../lab/tools/desktop-preview/market');
  const model = { free: false, input: 0.5, output: 1 };
  const rates = { enabled: true, input: '0.50', output: '1.00' };
  const account = { limited: true, remaining: 1n };
  assert.equal(offerRestriction(model, rates, account), '');
  assert.equal(
    offerRestriction(model, { ...rates, enabled: false }, account),
    'Paid models are off.',
  );
  assert.equal(
    offerRestriction(model, rates, { ...account, remaining: 0n }),
    'Chat spending limit reached.',
  );
  assert.equal(
    offerRestriction({ ...model, output: 1.5 }, rates, account),
    'This offer exceeds your rate limits.',
  );
  assert.equal(
    offerRestriction(
      { ...model, free: true },
      { ...rates, enabled: false },
      account,
    ),
    '',
  );
});

void test('a pinned preview seller carries its own price and quantization to confirmation', async () => {
  const { selectedOffer } =
    await import('../../lab/tools/desktop-preview/market');
  const base = { id: 'sample', input: 0.1, output: 0.3 };
  const seller = { name: 'Demo', input: 0.16, output: 0.48, quant: 'Q8' };
  assert.deepEqual(selectedOffer(base, seller), {
    id: 'sample',
    input: 0.16,
    output: 0.48,
    quantization: 'Q8',
    sellerName: 'Demo',
  });
  const row = await source('views/ModelRow.tsx.preview');
  assert.ok(row.includes('onSelect(selectedOffer(model, active))'));
  assert.ok(row.includes('seller={active}'));
});

void test('switching tools restores only the matching verified key and revocation hides it', async () => {
  const { activeSetup } =
    await import('../../lab/tools/desktop-preview/market');
  const tools = new Map([['Codex', { keyId: 'a', check: 'verified' }]]);
  assert.equal(activeSetup(tools, 'Pi', [{ id: 'a' }]), undefined);
  assert.equal(activeSetup(tools, 'Codex', [{ id: 'a' }])?.check, 'verified');
  assert.equal(activeSetup(tools, 'Codex', [{ id: 'b' }]), undefined);
  assert.equal(activeSetup(tools, 'Codex', []), undefined);
});

void test('comparison caps the shortlist at three and allows removal and replacement', async () => {
  const { toggleComparison } =
    await import('../../lab/tools/desktop-preview/market');
  const full = ['one', 'two', 'three'];
  assert.deepEqual(toggleComparison(full, 'four'), full);
  const pair = toggleComparison(full, 'two');
  assert.deepEqual(pair, ['one', 'three']);
  assert.deepEqual(toggleComparison(pair, 'four'), ['one', 'three', 'four']);
});

void test('model browsing offers favorite filtering, sortable columns and a shared comparison table', async () => {
  const row = await source('views/ModelRow.tsx.preview');
  assert.ok(row.includes('favorites.has(model.id)'));
  assert.ok(row.includes('caption="Compare models"'));
  assert.ok(
    row.includes("sortBy('Name')") && row.includes("sortBy('Lowest price')"),
  );
});

void test('response details use observed data and never label missing paid metrics as free', async () => {
  const kit = await source('views/PreviewKit.tsx.preview');
  assert.ok(kit.includes('generationSpeed(message.metrics)'));
  assert.ok(kit.includes('message.seller'));
  assert.ok(kit.includes('Cost unavailable'));
  assert.ok(
    (await source('brand-build.ts')).includes('<PreviewResponseSummary'),
  );
});

void test('agent launch guidance follows verification and failed checks stay visible', async () => {
  const keys = await source('views/UsdcApiKeys.tsx.preview');
  assert.ok(
    keys.includes(
      "connection?.path && check === 'verified' && tool !== 'other'",
    ),
  );
  assert.ok(keys.includes('Check failed'));
  assert.ok(
    keys.includes('Start Codex') && keys.includes('codex --profile gyblos'),
  );
});

void test('quick picks rank matching tasks and keep paid recommendations inside both limits', async () => {
  const { quickPicks } = await import('../../lab/tools/desktop-preview/market');
  const free = {
    id: 'a',
    free: true,
    input: 0,
    output: 0,
    categories: ['coding'],
  };
  const paid = {
    id: 'b',
    free: false,
    input: 1,
    output: 2,
    categories: ['reasoning'],
  };
  const offers = [paid, free, { ...paid, id: 'c', output: 4 }];
  const rates = { enabled: true, input: '2', output: '3' };
  const account = { limited: true, remaining: 1n };
  const picks = quickPicks(offers, rates, account, 1);
  assert.equal(picks.coding, free);
  assert.equal(picks.reasoning, paid);
  assert.equal(picks.cheapest, paid);
  assert.equal(picks.free, free);
  assert.equal(quickPicks(offers, rates, account, 0).reasoning, undefined);
  assert.equal(
    quickPicks(offers, rates, { ...account, remaining: 0n }, 1).cheapest,
    undefined,
  );
  assert.equal(
    quickPicks([paid], { ...rates, enabled: false }, account, 1).fastest,
    undefined,
  );
  assert.equal(quickPicks([paid], rates, account, 1).free, undefined);
});

void test('quick picks explain unavailable paid rates without marking multiple tasks as selected', async () => {
  const picker = await source('views/ModelDropdown.tsx.preview');
  const choices = picker.slice(
    picker.indexOf('picking ? shortcuts.map'),
    picker.indexOf(' : visible.map'),
  );
  assert.ok(choices.includes('Paid models are off'));
  assert.ok(!choices.includes('<Selected />'));
});

void test('the composer shares the catalog and session stars and previews without selecting', async () => {
  const picker = await source('views/ModelDropdown.tsx.preview');
  const row = await source('views/ModelRow.tsx.preview');
  assert.ok((await source('funds-build.ts')).includes('PREVIEW_MODELS'));
  assert.ok(
    row.includes('savedFavorites') && picker.includes('savedFavorites'),
  );
  assert.ok(picker.includes('onPointerEnter={() => setInspect(name)}'));
  assert.ok(picker.includes('onFocus={() => setInspect(name)}'));
  assert.ok(
    picker.includes('Input per 1M') && picker.includes('Output per 1M'),
  );
});

void test('each picker row has an independent favorite action without selecting the offer', async () => {
  const picker = await source('views/ModelDropdown.tsx.preview');
  assert.ok(picker.includes('onClick={() => toggleFavorite(first.id)}'));
  assert.ok(picker.includes('onClick={() => toggleFavorite(detail.id)}'));
});

void test('picker opens at its measured width to preserve the viewport gutter', async () => {
  const css = await source('preview.css');
  assert.match(css, /\.gy-picker:popover-open\s*\{\s*scale: 1;/);
});

void test('the compact model picker grows with results up to a scroll limit', async () => {
  const css = await source('preview.css');
  assert.match(
    css,
    /--seller-menu-width: calc\(21rem \+ var\(--publisher-rail\)\)/,
  );
  assert.match(
    css,
    /\.gy-browser \.preview-model-list \{\s*max-height: min\(15rem, 34vh\)/,
  );
  assert.doesNotMatch(css, /height: min\(25rem, 51vh\)/);
});

void test('quick picks use the filter toolbar instead of a model row', async () => {
  const picker = await source('views/ModelDropdown.tsx.preview');
  const toolbar = picker.slice(
    picker.indexOf('className="gy-labs"'),
    picker.indexOf('className="preview-model-list"'),
  );
  assert.match(toolbar, /Quick picks/);
});

void test('the composer anchors the picker left and aligns details with the bottom of its list', async () => {
  const css = await source('preview.css');
  assert.match(css, /\.ui-model-trigger\s*\{\s*order: -1;/);
  assert.match(css, /@container composer-bar/);
  assert.match(css, /\.gy-inspector\s*\{\s*position: absolute;\s*bottom: 0;/);
});

void test('the model picker keeps a scrollable publisher column on the left', async () => {
  const css = await source('preview.css');
  const rail = css.match(/\.gy-labs \{([^}]+)\}/)?.[1] ?? '';
  assert.match(rail, /inset: 0 auto 0 0/);
  assert.match(rail, /flex-direction: column/);
  assert.match(rail, /overflow-y: auto/);
});

void test('model facts and catalog navigation pair icons with text', async () => {
  const picker = await source('views/ModelDropdown.tsx.preview');
  assert.match(picker, /label="Context" value=\{<><Stack /);
  assert.match(picker, /label="Input per 1M" value=\{<><ArrowDownLeft /);
  assert.match(picker, /label="Output per 1M" value=\{<><ArrowUpRight /);
  assert.match(picker, /label="View all models"\s+leading=\{<SquaresFour /);
});

void test('the network filter uses a globe instead of borrowing a publisher logo', async () => {
  const picker = await source('views/ModelDropdown.tsx.preview');
  assert.match(picker, /item.source === MODEL_SOURCE.ANNOUNCED \? <Globe /);
});

void test('catalog sorting uses flat labels aligned with the row text', async () => {
  const css = await source('preview.css');
  const sort =
    css
      .replace(/\s+/g, ' ')
      .split('.preview-model-columns > .ui-button.ui-button--ghost {')[1]
      ?.split('}')[0] ?? '';
  assert.ok(sort.includes('background: transparent'));
  assert.ok(sort.includes('padding: 0'));
});

void test('publisher filters use the same corners as other icon buttons', async () => {
  const css = await source('preview.css');
  const rail =
    css.split('.gy-picker .gy-labs .ui-icon-button {')[1]?.split('}')[0] ?? '';
  assert.ok(rail.includes('border-radius: var(--radius-option)'));
});
