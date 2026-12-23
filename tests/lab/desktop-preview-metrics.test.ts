import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { previewStyles } from '../support/desktop-preview-styles';

void test('Payments uses a single history table for both sources', async () => {
  const { transformBrand } =
    await import('../../lab/tools/desktop-preview/brand-build');
  const view = async (name: string) => {
    const file = 'apps/desktop/src/ui/' + name + '.tsx';
    const original = await readFile(file, 'utf8');
    return transformBrand(original, file, 'apps/desktop') ?? original;
  };
  const history = await view('SpendingHistory');
  assert.equal(history.match(/<ScrollTable\b/g)?.length, 1);
  assert.match(history, /<DataCell label="Source">/);
  assert.match(history, /<DataCell label="Source">\{row\.source \?/);
  assert.doesNotMatch(history, /<Badge/);
  const budget = (await view('X402Payments')).split(
    'export function X402History',
  )[0]!;
  assert.doesNotMatch(budget, /<ScrollTable|<X402History|Chat spending table/);
});

void test('Payments exposes the wallet directly and Activity lists usage without a payment ledger', async () => {
  const { transformBrand } =
    await import('../../lab/tools/desktop-preview/brand-build');
  const view = async (name: string) => {
    const file = 'apps/desktop/src/ui/' + name + '.tsx';
    const source = await readFile(file, 'utf8');
    return transformBrand(source, file, 'apps/desktop') ?? source;
  };
  assert.match(
    await view('Payments'),
    /<PagePanel>\s*<TabBar[\s\S]*?<WalletOverview/,
  );
  assert.doesNotMatch(await view('Activity'), /<HistorySummary|<X402History/);
});

void test('usage ranges roll back from now and keep unknown tokens distinct from zero', async () => {
  const { usageReport } = await import('../../lab/tools/desktop-preview/usage');
  const { HISTORY_RANGE } = await import('@gyblos/desktop/history-constants');
  const day = 86_400_000;
  const now = new Date(2026, 10, 18, 12).getTime();
  const chat = {
    id: 'a',
    title: 'First chat',
    source: 'Chat' as const,
    at: now,
    tokens: 12,
  };
  const api = { ...chat, id: 'b', source: 'API' as const, tokens: null };
  const events = [
    chat,
    api,
    { ...chat, at: now - 23 * 3_600_000, tokens: 8 },
    { ...chat, at: now - 25 * 3_600_000, tokens: 50 },
    { ...chat, at: now - 29 * day, tokens: 40 },
    { ...chat, at: now - 31 * day, tokens: 100 },
  ];
  const report = (range: (typeof HISTORY_RANGE)[keyof typeof HISTORY_RANGE]) =>
    usageReport(events, range, now);
  assert.deepEqual(report(HISTORY_RANGE.DAY).totals, {
    Chat: 2,
    API: 1,
    tokens: 20,
    measured: 2,
  });
  assert.equal(
    report(HISTORY_RANGE.DAY).rows.find((row) => row.id === chat.id)?.count,
    2,
  );
  assert.equal(report(HISTORY_RANGE.MONTH).totals.tokens, 110);
  assert.equal(report(HISTORY_RANGE.ALL).totals.tokens, 210);
  assert.equal(
    usageReport([{ ...api, tokens: 0 }], HISTORY_RANGE.DAY, now).totals
      .measured,
    1,
  );
});

void test('usage windows include their first millisecond and exclude the one before', async () => {
  const { previousUsageTotals, usageReport } =
    await import('../../lab/tools/desktop-preview/usage');
  const { HISTORY_RANGE } = await import('@gyblos/desktop/history-constants');
  const day = 86_400_000;
  const now = new Date(2026, 10, 18, 12).getTime();
  const event = (at: number) => ({
    id: 'example',
    source: 'Chat' as const,
    title: 'Chat',
    at,
    tokens: 1,
  });
  const events = [
    now,
    now - 7 * day,
    now - 7 * day - 1,
    now - 14 * day,
    now - 14 * day - 1,
    now + 1,
  ].map(event);
  assert.equal(usageReport(events, HISTORY_RANGE.WEEK, now).totals.Chat, 2);
  assert.equal(previousUsageTotals(events, HISTORY_RANGE.WEEK, now)?.Chat, 2);
});

void test('usage cards compare the previous window of the same length', async () => {
  const { previousUsageTotals, usageChange } =
    await import('../../lab/tools/desktop-preview/usage');
  const { HISTORY_RANGE } = await import('@gyblos/desktop/history-constants');
  const day = 86_400_000;
  const now = new Date(2026, 10, 18, 12).getTime();
  const events = [1, 8, 10, 13, 15].map((days) => ({
    id: 'example',
    source: 'Chat' as const,
    title: 'Chat',
    at: now - days * day,
    tokens: 12,
  }));
  assert.deepEqual(previousUsageTotals(events, HISTORY_RANGE.WEEK, now), {
    Chat: 3,
    API: 0,
    tokens: 36,
    measured: 3,
  });
  assert.equal(previousUsageTotals(events, HISTORY_RANGE.ALL, now), null);
  assert.equal(usageChange(36, 24), 50);
  assert.equal(usageChange(50, 0), null);
});

void test('Usage and Billing history switch ranges with the same segmented tabs', async () => {
  for (const name of ['ActivitySessions', 'SpendingHistory']) {
    const source = await readFile(
      'apps/desktop/src/ui/' + name + '.tsx',
      'utf8',
    );
    assert.match(
      source,
      /<FilterChips\s+segmented\s+label="(?:Usage period|Period)"/,
      name,
    );
    assert.match(source, /HISTORY_RANGE/, name);
    assert.doesNotMatch(
      source,
      /This month|Last 30 days|<ChoiceMenu[^>]*label="(?:Usage period|Period)"/,
      name,
    );
  }
});

void test('Activity and payments render the shared metric cards', async () => {
  const { transformBrand } =
    await import('../../lab/tools/desktop-preview/brand-build');
  for (const name of ['ActivitySessions', 'Payments']) {
    const file = 'apps/desktop/src/ui/' + name + '.tsx';
    const source = await readFile(file, 'utf8');
    const view = transformBrand(source, file, 'apps/desktop') ?? source;
    assert.match(view, /<StatGrid>/, name);
    assert.match(view, /<StatCard\b/, name);
  }
});

void test('Payments presents three spending metrics and shows the wallet address once', async () => {
  const { transformBrand } =
    await import('../../lab/tools/desktop-preview/brand-build');
  const file = 'apps/desktop/src/ui/Payments.tsx';
  const view = transformBrand(
    await readFile(file, 'utf8'),
    file,
    'apps/desktop',
  );
  assert.ok(view);
  assert.doesNotMatch(view, /ui-wallet-overview|Wallet address · Solana/);
  assert.doesNotMatch(view, /<code title=\{address\}>/);
  assert.match(view, /<ValueField label="Wallet address" value=\{address\}>/);
  assert.equal(view.match(/label="Wallet address"/g)?.length, 1);
  assert.equal(view.match(/<StatCard\b/g)?.length, 3);
});

void test('metric changes distinguish unchanged readings from missing comparisons', async () => {
  const { usageChange } = await import('../../lab/tools/desktop-preview/usage');
  assert.equal(usageChange(0, 0), 0);
  assert.equal(usageChange(100, 100), 0);
  assert.equal(usageChange(0, 100), -100);
  assert.equal(usageChange(1, 0), null);
  assert.equal(usageChange(null, 100), null);
  assert.equal(usageChange(0, null), null);
});

void test('unobserved sources have neither a measured amount nor a measured change', async () => {
  const { measuredMetric } =
    await import('../../lab/tools/desktop-preview/usage');
  assert.deepEqual(measuredMetric(false, 0, 0), { value: null, change: null });
  assert.deepEqual(measuredMetric(true, 0, 0), { value: 0, change: 0 });
});

void test('wallet actions belong to their payment method in the preview', async () => {
  const { transformBrand } =
    await import('../../lab/tools/desktop-preview/brand-build');
  const render = async (name: string) => {
    const path = 'apps/desktop/src/ui/' + name + '.tsx';
    return (
      transformBrand(await readFile(path, 'utf8'), path, 'apps/desktop') ?? ''
    );
  };
  const payments = await render('Payments');
  assert.match(
    payments,
    /aria-label="Spending limit"[\s\S]*?onClick=\{onBudget\}/,
  );
  assert.match(payments, /label="Available USDC"/);
  assert.doesNotMatch(
    payments + (await render('X402Payments')),
    /account (budget|spending limit)/i,
  );
  assert.doesNotMatch(await render('SpendingHistory'), /action=\{actions\}/);
});

void test('Wallet details opts into the large preview dialog', async () => {
  const { transformBrand } =
    await import('../../lab/tools/desktop-preview/brand-build');
  const path = 'apps/desktop/src/ui/Payments.tsx';
  const payments = transformBrand(
    await readFile(path, 'utf8'),
    path,
    'apps/desktop',
  );
  assert.match(payments ?? '', /<Modal title="Wallet details" size="lg"/);
});

void test('preview screens name the chain only when identifying the network to fund', async () => {
  const { transformBrand } =
    await import('../../lab/tools/desktop-preview/brand-build');
  const directory = 'apps/desktop/src/ui';
  for (const file of await readdir(directory)) {
    if (!file.endsWith('.tsx')) continue;
    const path = directory + '/' + file;
    const source = await readFile(path, 'utf8');
    const view = transformBrand(source, path, 'apps/desktop') ?? source;
    const instructions =
      file === 'BuyerFunding.tsx'
        ? [
            'select USDC and Solana Devnet at the Circle faucet',
            'Send real USDC on Solana',
          ]
        : [];
    for (const instruction of instructions)
      assert.ok(view.includes(instruction), instruction);
    const labels = instructions.reduce(
      (text, instruction) => text.replace(instruction, ''),
      view,
    );
    assert.equal(/(?<![@./])\bsolana\b(?![.:/])/i.test(labels), false, file);
  }
});

void test('preview omits the free-network composer caption and retains operational status copy', async () => {
  const { transformBrand } =
    await import('../../lab/tools/desktop-preview/brand-build');
  const chat = await readFile(
    new URL('../../apps/desktop/src/ui/ChatModelControls.tsx', import.meta.url),
    'utf8',
  );
  const preview =
    transformBrand(chat, '/desktop/src/ui/ChatModelControls.tsx', '/desktop') ??
    chat;
  assert.doesNotMatch(preview, /Free · Gyblos network/);
  for (const status of [
    'Generating…',
    'Authorize in Billing',
    "'x402'",
    'Esc to stop',
  ])
    assert.ok(preview.includes(status));
});

void test('preview payment, session and key lists use the same table component', async () => {
  const { transformBrand } =
    await import('../../lab/tools/desktop-preview/brand-build');
  for (const view of ['SpendingHistory', 'ActivitySessions', 'UsdcApiKeys']) {
    const file = 'apps/desktop/src/ui/' + view + '.tsx';
    const source = await readFile(file, 'utf8');
    const rendered = transformBrand(source, file, 'apps/desktop') ?? source;
    assert.ok(
      rendered.includes('<ScrollTable'),
      view + ' must use the shared table',
    );
    assert.doesNotMatch(rendered, /<(?:DataTable|table)\b/);
  }
});

void test('preview composer keeps the tools icon, opens its menus upward and seeds past chats', async () => {
  const { transformBrand } =
    await import('../../lab/tools/desktop-preview/brand-build');
  const tools = 'apps/desktop/src/ui/ChatTools.tsx';
  const toolsSource = await readFile(tools, 'utf8');
  const toolsView =
    transformBrand(toolsSource, tools, 'apps/desktop') ?? toolsSource;
  assert.match(toolsView, /trigger=\{<Wrench\b/);
  const dropdown = 'apps/desktop/src/ui/Dropdown.tsx';
  const dropdownSource = await readFile(dropdown, 'utf8');
  const dropdownView =
    transformBrand(dropdownSource, dropdown, 'apps/desktop') ?? dropdownSource;
  assert.match(dropdownView, /anchor\.closest\('\.composer'\)/);
  const host = await readFile('lab/tools/desktop-preview/host.ts', 'utf8');
  assert.doesNotMatch(
    host,
    /setDraft\(title\)/,
    'sample sidebar chats must contain messages, not empty drafts',
  );
});

void test('preview menus that open upward stay glued to their trigger when their height changes', async () => {
  const { transformBrand } =
    await import('../../lab/tools/desktop-preview/brand-build');
  const dropdown = 'apps/desktop/src/ui/Dropdown.tsx';
  const dropdownSource = await readFile(dropdown, 'utf8');
  const dropdownView =
    transformBrand(dropdownSource, dropdown, 'apps/desktop') ?? dropdownSource;
  assert.match(
    dropdownView,
    /menu\.style\.bottom = up\s*\?/,
    'an upward menu is anchored by its bottom edge, not a top computed from a stale height',
  );
  const picker = await readFile(
    'lab/tools/desktop-preview/views/ModelDropdown.tsx.preview',
    'utf8',
  );
  assert.match(
    picker,
    /panel\.style\.bottom = /,
    'the seller panel follows the model menu bottom edge',
  );
});

void test('preview model picker keeps one selection signal, short seller rows and aligned columns', async () => {
  const picker = await readFile(
    'lab/tools/desktop-preview/views/ModelDropdown.tsx.preview',
    'utf8',
  );
  const css = await previewStyles();
  assert.doesNotMatch(
    picker,
    /' · Needs funds'|'Needs funds' : ''/,
    'the balance line and wallet icon say a model needs funds; rows do not repeat it',
  );
  assert.match(picker, /\\u2060…\\u2060/, 'a shortened seller id never wraps');
  assert.match(
    picker,
    /className="preview-offer-price"/,
    'the price sits in its own column',
  );
  assert.match(
    picker,
    /'Same seller as '/,
    'strategies that pick the same seller say so',
  );
  assert.match(
    picker,
    /className="gy-slot"/,
    'the check and the star share one slot beside the name',
  );
  assert.doesNotMatch(
    css,
    /\.preview-model-menu \.dropdown-row\[data-active\] \{\n {2}background: var\(--soft\)/,
    'the open model row is not tinted with the accent',
  );
  assert.match(
    css,
    /\.dropdown-row\[data-strategy\] \{\n {2}align-items: center;/,
  );
  assert.match(
    css,
    /\.preview-model-menu\[data-split\] \.preview-menu-actions,\nhtml \.app\.desktop-frame \.preview-seller-flyout \.dropdown-footer \{\n {2}margin-top: auto;/,
  );
  assert.match(
    css,
    /--preview-name-type: 'Instrument Sans'/,
    'model names do not mix in mono digits',
  );
});

void test('preview Connections leads with a tool grid and an inline setup guide', async () => {
  const { transformBrand } =
    await import('../../lab/tools/desktop-preview/brand-build');
  const keys = await readFile(
    'lab/tools/desktop-preview/views/UsdcApiKeys.tsx.preview',
    'utf8',
  );
  assert.match(keys, /className="preview-tool-grid"/);
  assert.match(keys, /aria-pressed=\{/, 'tool cards are toggle buttons');
  assert.match(keys, /'Configured'/, 'each tool shows its setup state');
  assert.match(keys, /className="preview-tool-guide"/);
  assert.doesNotMatch(
    keys,
    /view === 'choose'|view === 'guide'/,
    'tool setup no longer hides inside a modal',
  );
  assert.match(
    keys,
    /selectedSetup\.keyId === guideKey\?\.id/,
    'only the selected tool and matching key can restore copy progress',
  );
  const chat = 'apps/desktop/src/ui/ChatEmptyState.tsx';
  const source = await readFile(chat, 'utf8');
  const rendered = transformBrand(source, chat, 'apps/desktop') ?? source;
  assert.ok(
    rendered.includes('<ConnectEntry'),
    'the empty chat offers to connect a dev tool',
  );
});

void test('the desktop preview uses the approved live turn activity component', async () => {
  const source = await readFile('apps/desktop/src/ui/ChatAnswer.tsx', 'utf8');
  assert.match(source, /<TurnActivity/);
});

void test('Compare sellers opens the detail of that model', async () => {
  const picker = await readFile(
    'lab/tools/desktop-preview/views/ModelDropdown.tsx.preview',
    'utf8',
  );
  const row = await readFile(
    'lab/tools/desktop-preview/views/ModelRow.tsx.preview',
    'utf8',
  );
  assert.doesNotMatch(picker, /sellers in Models/);
  assert.doesNotMatch(
    picker + row,
    /previewOpenModel/,
    'the catalog rows are other models; matching them by name opened the wrong detail',
  );
  assert.match(picker, /setCompare\(active\)/);
  assert.match(
    picker,
    /<Modal\s+title=\{compare\}\s+size="lg"[\s\S]*compareOffers\.map/,
    'the dialog lists the sellers of the exact model being compared',
  );
});

void test('Payments history tables become cards in narrow layouts', async () => {
  const css = await previewStyles();
  assert.match(
    css,
    /@container \(max-width: 620px\)\s*\{[^@]*\.ui-table-region \.ui-data-table tbody tr \{\s*display: grid;/,
  );
});
