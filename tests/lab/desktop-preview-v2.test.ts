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

void test('the preview footer groups status and wallet controls together', async () => {
  const css = await source('preview.css');
  assert.match(
    css,
    /footer\.preview-status-bar\s*\{[^}]*justify-content: flex-start/,
  );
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
  assert.ok(keys.includes('Connection verified · simulated'));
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
