// Guards the buyer's no-accordion interaction rule without launching payment services.
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { PAYMENT_METHOD } from '@gyblos/desktop/constants';

const buyerScreens = [
  'apps/desktop/src/desktop-app.tsx',
  'apps/desktop/src/ui/Connections.tsx',
  'apps/desktop/src/ui/Chat.tsx',
  'apps/desktop/src/ui/ChatPaymentSelector.tsx',
  'apps/desktop/src/ui/SpendingHistory.tsx',
];

void test('buyer screens keep content visible without accordions', async () => {
  for (const screen of buyerScreens) {
    const source = await readFile(screen, 'utf8');
    assert.doesNotMatch(source, /<details\b|<summary\b/, screen);
    if (screen.endsWith('/Connections.tsx') || screen.endsWith('/Chat.tsx')) {
      assert.doesNotMatch(
        source,
        /aria-expanded|MOTION_VARIANT\.EXPAND/,
        screen,
      );
    }
  }
});

void test('shared exclusive selection uses native radio controls', async () => {
  const source = await readFile('apps/desktop/src/ui/UI.tsx', 'utf8');
  const start = source.indexOf('export function ChoiceCard');
  const end = source.indexOf('export function MenuItem', start);
  const choice = source.slice(start, end);
  assert.match(choice, /type="radio"/);
  assert.doesNotMatch(choice, /aria-pressed/);
});

void test('preview web services never claim to be connected', async () => {
  const source = await readFile('apps/desktop/src/ui/ChatTools.tsx', 'utf8');
  assert.doesNotMatch(source, /'Connected'|'Connect and enable'/);
  assert.match(source, /Not connected/);
  assert.match(source, /preview/i);
  const plugins = await readFile(
    'apps/desktop/src/ui/Applications.tsx',
    'utf8',
  );
  assert.doesNotMatch(plugins, /'Connected'|'Connect and enable'/);
  assert.match(plugins, /Not available yet/);
});

void test('the model picker alone shows the approved chat selector caret', async () => {
  const picker = await readFile(
    'apps/desktop/src/ui/ModelDropdown.tsx',
    'utf8',
  );
  assert.match(
    picker,
    /<CaretDown\s+size=\{12\}\s+weight="bold"\s+className="preview-trigger-caret"/,
  );
  for (const screen of [
    'apps/desktop/src/ui/ChatTools.tsx',
    'apps/desktop/src/ui/ChatPaymentSelector.tsx',
  ]) {
    const source = await readFile(screen, 'utf8');
    assert.doesNotMatch(source, /CaretDown/, screen);
  }
});

void test('every searchable desktop menu shows an empty state when nothing matches', async () => {
  const directory = 'apps/desktop/src/ui';
  const menus = [];
  for (const file of await readdir(directory)) {
    if (!file.endsWith('.tsx')) continue;
    const source = await readFile(`${directory}/${file}`, 'utf8');
    const searchable = source.match(/searchLabel=/g)?.length ?? 0;
    if (!searchable) continue;
    menus.push(file);
    const emptyStates =
      source.match(/className="dropdown-note" role="status"/g)?.length ?? 0;
    assert.ok(emptyStates >= searchable, file);
  }
  assert.ok(menus.includes('Management.tsx'));
});

void test('desktop detail and confirmation dialogs use the approved widths', async () => {
  const ui = 'apps/desktop/src/ui/';
  const settings = await readFile(ui + 'Settings.tsx', 'utf8');
  assert.match(settings, /title="About Gyblos"\s+size="sm"/);
  assert.match(settings, /title="Design system"\s+size="lg"/);
  assert.match(
    await readFile(ui + 'Payments.tsx', 'utf8'),
    /title="Wallet details"\s+size="lg"/,
  );
  assert.match(
    await readFile(ui + 'UsdcApiKeyDetails.tsx', 'utf8'),
    /title="Revoke API key\?"\s+size="sm"/,
  );
});

void test('network search shows results only for a submitted model ID', async () => {
  const source = await readFile(
    'apps/desktop/src/ui/NetworkCatalog.tsx',
    'utf8',
  );
  assert.match(
    source,
    /snapshot\.query && query\.trim\(\) === snapshot\.query && !expanded/,
  );
});

void test('the native Limits view fits the approved narrow window and identifies the limit-used card', async () => {
  const desktop = await readFile('apps/desktop/src/constants.ts', 'utf8');
  const minimum = /MIN_WIDTH:\s*(\d+)/.exec(desktop);
  assert.ok(minimum && Number(minimum[1]) <= 596);
  const limits = await readFile(
    'apps/desktop/src/ui/SpendingLimits.tsx',
    'utf8',
  );
  assert.match(
    limits,
    /aria-label="Limit used">\s*<h3>Spending limit used<\/h3>/,
  );
});

void test('composer balance uses a live inline spinner only while the payer balance is read', async () => {
  const chat = await readFile('apps/desktop/src/ui/Chat.tsx', 'utf8');
  assert.match(chat, /checking=\{active && usingX402 && !!payer && loading\}/);
  const composer = await readFile(
    'apps/desktop/src/ui/ComposerFunding.tsx',
    'utf8',
  );
  assert.match(composer, /checking: boolean;/);
  assert.match(composer, /aria-live="polite"/);
  assert.match(composer, /aria-busy=\{checking\}/);
  assert.match(composer, /<InlineSpinner \/>/);
  assert.match(composer, /Checking balance…/);
  assert.match(composer, /fundingAmount\(funding\.balanceAtomic\)/);
  assert.match(
    composer,
    /<span className="sr-only">Balance · last checked · <\/span>/,
  );
  assert.doesNotMatch(composer, /Last checked ·/);
  const observation = await readFile(
    'apps/desktop/src/ui/useBuyerFunding.ts',
    'utf8',
  );
  assert.match(observation, /setSnapshot\(undefined\)/);
  const ui = await readFile('apps/desktop/src/ui/UI.tsx', 'utf8');
  assert.match(ui, /export function InlineSpinner\(/);
  const css = await readFile('apps/desktop/src/ui/ui.css', 'utf8');
  assert.match(
    css,
    /\.ui-inline-spinner\s*\{[^}]*display: inline-flex;[^}]*animation: pk-spin 800ms linear infinite;/,
  );
  assert.match(css, /@keyframes pk-spin/);
  assert.match(
    css,
    /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.desktop-frame \.ui-inline-spinner\s*\{\s*animation: none;/,
  );
});

void test('chat model picker keeps funds actions compact and leaves balance in the composer tab', async () => {
  const picker = await readFile(
    'apps/desktop/src/ui/ModelDropdown.tsx',
    'utf8',
  );
  assert.doesNotMatch(picker, /ModelMenuBalance/);
  assert.doesNotMatch(picker, /balanceStatus/);
  assert.match(picker, /className="preview-menu-actions"/);
  assert.match(picker, /label="Add funds"/);
  assert.match(picker, /label="View all models"/);
  assert.ok(
    picker.indexOf('label="Add funds"') <
      picker.indexOf('label="View all models"'),
  );
  assert.match(picker, /setAddingFunds\(true\)/);
  const files = await readdir('apps/desktop/src/ui');
  assert.equal(files.includes('ModelMenuBalance.tsx'), false);
  const css = await readFile('apps/desktop/src/ui/buyer-controls.css', 'utf8');
  assert.match(css, /\.preview-menu-actions\s*\{[^}]*display: flex/);
  assert.match(css, /\.preview-menu-actions \.dropdown-footer\s*\{/);
  assert.doesNotMatch(css, /\.pk-balance-line/);
  const design = await readFile(
    'apps/desktop/src/ui/desktop-design.css',
    'utf8',
  );
  assert.match(
    design,
    /\.preview-model-menu\[data-split\]\s+\.preview-menu-actions[^{]*\{[^}]*margin-top: auto;/,
  );
});

void test('the chat picker refreshes its balance on open and distinguishes a missing payer from a pending read', async () => {
  const { buyerBalanceStatus, emptyX402 } =
    await import('@gyblos/desktop/x402-model');
  const summary = emptyX402();
  assert.equal(buyerBalanceStatus(true, undefined, false), 'Checking…');
  assert.equal(buyerBalanceStatus(false, undefined, false), 'No status');
  assert.equal(
    buyerBalanceStatus(false, { summary, error: 'failed' }, false),
    'No status',
  );
  assert.equal(
    buyerBalanceStatus(
      false,
      { summary: { ...summary, available: false } },
      false,
    ),
    'No status',
  );
  assert.equal(buyerBalanceStatus(false, { summary }, false), 'No payer');
  assert.equal(buyerBalanceStatus(false, { summary }, true), 'No reading');
  const picker = await readFile(
    'apps/desktop/src/ui/ModelDropdown.tsx',
    'utf8',
  );
  assert.match(picker, /onOpen=\{props.refreshFunding\}/);
});

void test('history search consumes Escape before the window stop shortcut', async () => {
  const history = await readFile(
    'apps/desktop/src/ui/ConversationHistory.tsx',
    'utf8',
  );
  assert.match(history, /event\.stopPropagation\(\);\s*closeSearch\(\)/);
});

void test('key setup uses the selected key and connects each coding tool in one step', async () => {
  const keys = await readFile('apps/desktop/src/ui/UsdcApiKeys.tsx', 'utf8');
  assert.match(keys, /action: USDC_API_ACTION.COPY_URL,\s*id: guideKey.id/);
  assert.match(
    keys,
    /action: USDC_API_ACTION.WRITE_AGENT,\s*id: keyId,\s*tool: choice/,
  );
  assert.match(keys, /onClick=\{\(\) => connect\(guideKey.id, agent\)\}/);
  assert.match(keys, /'Connect again'/);
  assert.match(
    keys,
    /<Notice tone=\{TONE.DANGER\}>\{connection.error\}<\/Notice>/,
  );
  assert.doesNotMatch(keys, /GYBLOS_API_KEY|KeyConfiguration/);
  assert.match(
    keys,
    /const connectLocked =\s+busy \|\|\s+!!snapshot\?\.blocked \|\|\s+\(!!state\.error && state\.error !== connection\.error\);/,
  );
  assert.match(
    keys,
    /disabled=\{connectLocked\}\s+onClick=\{\(\) => connect\(guideKey\.id, agent\)\}/,
  );
});

void test('API keys lists the masked keys before Connect a tool, with Connect and Manage actions and copy only at creation', async () => {
  const keys = (
    await readFile('apps/desktop/src/ui/UsdcApiKeys.tsx', 'utf8')
  ).replace(/\s+/g, ' ');
  const details = await readFile(
    'apps/desktop/src/ui/UsdcApiKeyDetails.tsx',
    'utf8',
  );
  const table = keys.indexOf('<h2>API keys</h2>');
  const tool = keys.indexOf(
    '<h2 id="preview-tools-heading">Connect a tool</h2>',
  );
  assert.ok(table > 0 && tool > table);
  assert.match(
    keys,
    /headings=\{\[ ?'Name', 'API key', 'State', 'Used \/ limit', 'Actions',? ?\]\}/,
  );
  assert.ok(keys.includes("label={'Manage ' + item.name}"));
  assert.ok(keys.includes('<GearSix'));
  assert.ok(keys.includes('<LinkSimple'));
  assert.ok(keys.includes('usdcApiKeyPreview'));
  assert.ok(keys.includes('dismissCreated(createdId)'));
  assert.ok(
    (await readFile('apps/desktop/src/ui/useUsdcApiKeys.ts', 'utf8')).includes(
      'USDC_API_ACTION.FINISH_CREATE',
    ),
  );
  assert.ok(
    keys.includes(
      'One key per tool or computer. Each key has its own limit; usage and spending for every key are in Usage and Billing.',
    ),
  );
  assert.doesNotMatch(keys, /\bInfo\b|Copy API key for|UsdcApiKeyField/);
  assert.doesNotMatch(details, /Copy API key|Show API key|reveal/i);
});

void test('usage remains accessible after a send error and limits management opens USDC connections', async () => {
  const ui = 'apps/desktop/src/ui/';
  const sessions = await readFile(ui + 'ActivitySessions.tsx', 'utf8');
  assert.doesNotMatch(sessions, /!x402.state.error/);
  assert.match(sessions, /X402_ACTION.STATUS/);
  const payments = await readFile(ui + 'Payments.tsx', 'utf8');
  assert.match(payments, /manage=\{props\.onConnections\}/);
  assert.doesNotMatch(payments, /openUsdc|onPaymentMethod/);
});

void test('both payment wallet views use the same payer-scoped observation', async () => {
  const methods = await readFile(
    'apps/desktop/src/ui/PaymentMethods.tsx',
    'utf8',
  );
  assert.match(methods, /observation.refresh\(\);\s*onDetails\(\)/);
  for (const name of ['WalletDetails', 'PaymentMethods']) {
    const source = await readFile(
      'apps/desktop/src/ui/' + name + '.tsx',
      'utf8',
    );
    assert.doesNotMatch(source, /= useBuyerFunding\(/);
  }
});

void test('chat budget management and actual spending sources remain independent of form input', async () => {
  const limits = await readFile(
    'apps/desktop/src/ui/SpendingLimits.tsx',
    'utf8',
  );
  assert.doesNotMatch(
    limits,
    /!available && \(\s*<Button|!keys \|\| !keys.keys.length/,
  );
});

void test('Markdown export keeps a leading code fence on its own line', async () => {
  const { conversationMarkdown } = await import('@gyblos/desktop/chat-history');
  const fence = ['```ts', 'const value = 1;', '```'].join('\n');
  assert.equal(
    conversationMarkdown('Example', [{ role: 'assistant', text: fence }]),
    '# Example\n\n**Gyblos:**\n\n' + fence,
  );
  for (const opener of ['```ts', '~~~~js', '````']) {
    const stopped = opener + '\ncode';
    const closing = opener.replace(/[a-z]+$/, '');
    assert.equal(
      conversationMarkdown('Example', [
        { role: 'assistant', text: stopped },
        { role: 'user', text: 'Next?' },
      ]),
      '# Example\n\n**Gyblos:**\n\n' +
        stopped +
        '\n' +
        closing +
        '\n\n**You:**\n\nNext?',
    );
  }
});

void test('paid seller maximum names its currency and pending activity shows the Gyblos mark', async () => {
  const seller = await readFile(
    'apps/desktop/src/ui/PaidSellerDialog.tsx',
    'utf8',
  );
  assert.match(
    seller,
    /htmlFor="paid-response-maximum">\s*Maximum per response<span className="sr-only"> \(USDC\)<\/span>/,
  );
  const turn = await readFile('apps/desktop/src/ui/TurnActivity.tsx', 'utf8');
  assert.match(turn, /state === MESSAGE_STATE.PENDING && <SignalMark/);
});

void test('model catalog rows name one model and show a mode only for the model in use', async () => {
  const source = await readFile(
    'apps/desktop/src/ui/CatalogOffers.tsx',
    'utf8',
  );
  assert.doesNotMatch(source, /\{groups\.size\} models/);
  assert.doesNotMatch(source, /: '—'/);
  const css = (
    await readFile('apps/desktop/src/ui/desktop-design.css', 'utf8')
  ).replace(/\s+/g, ' ');
  assert.match(
    css,
    /\.desktop-frame \.preview-model-mode:not\(:empty\) \{[^}]*border-radius: 999px/,
  );
});

void test('spending limit actions share the compact action button', async () => {
  const source = await readFile(
    'apps/desktop/src/ui/SpendingLimits.tsx',
    'utf8',
  );
  assert.match(
    source,
    /<ActionButton\s+icon=\{<\w+ size=\{16\} \/>\}\s+label="Manage chat budget"/,
  );
});

void test('disabled funding reads report no pending load and wallet details show checking while revalidating', async () => {
  const hook = await readFile('apps/desktop/src/ui/useBuyerFunding.ts', 'utf8');
  assert.match(hook, /loading: enabled && !current/);
  const details = await readFile(
    'apps/desktop/src/ui/WalletDetails.tsx',
    'utf8',
  );
  assert.match(details, /loading[\s\S]{0,120}'Checking balance…'/);
});

void test('USDC is the only desktop payment method and payment row', async () => {
  assert.deepEqual(Object.values(PAYMENT_METHOD), [PAYMENT_METHOD.USDC]);
  const source = await readFile(
    'apps/desktop/src/ui/PaymentMethods.tsx',
    'utf8',
  );
  assert.deepEqual(
    [
      ...source.matchAll(
        /className="preview-method-row" aria-label="([^"]+)"/g,
      ),
    ].map((match) => match[1]),
    ['USDC buyer wallet'],
  );
});

void test('both add funds buttons are not gated on the balance snapshot', async () => {
  for (const screen of [
    'apps/desktop/src/ui/WalletDetails.tsx',
    'apps/desktop/src/ui/PaymentMethods.tsx',
  ]) {
    const source = await readFile(screen, 'utf8');
    const button = source.match(
      /<Button\b[^>]*>\s*(?:<Plus\b[^>]*\/>\s*)?Add funds/,
    );
    assert.ok(button, `${screen} renders an Add funds button`);
    assert.match(button[0], /onClick=\{onAddFunds\}/);
    assert.doesNotMatch(button[0], /!funding/);
  }
});
