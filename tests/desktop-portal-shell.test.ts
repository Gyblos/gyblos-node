import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

void test('the mode switch is a radiogroup with roving tabindex and arrow movement', async () => {
  const source = await readFile(
    'apps/desktop/src/ui/SegmentedControl.tsx',
    'utf8',
  );
  assert.match(source, /role="radiogroup"/);
  assert.match(source, /role="radio"/);
  assert.match(source, /aria-checked={active}/);
  assert.match(source, /tabIndex={active \? 0 : -1}/);
  assert.match(source, /ArrowRight/);
  assert.match(source, /ArrowLeft/);
});

void test('the mode switch sits in the leading titlebar cluster beside the navigation arrows', async () => {
  const titlebar = await readFile(
    'apps/desktop/src/ui/WindowTitlebar.tsx',
    'utf8',
  );
  const navFnStart = titlebar.indexOf('function WindowNavigation');
  const navFnEnd = titlebar.indexOf('export function WindowTitlebar');
  assert.ok(navFnStart > 0 && navFnEnd > navFnStart, 'WindowNavigation exists');
  const navFn = titlebar.slice(navFnStart, navFnEnd);
  const navigation = navFn.indexOf('ui-window-navigation');
  const leadingSlot = navFn.indexOf('{props.leading}');
  assert.ok(
    leadingSlot > navigation,
    'leading slot renders after the navigation arrows',
  );
  const headerJsx = titlebar.slice(navFnEnd);
  const leadingClose = headerJsx.indexOf('<div className="top-actions">');
  assert.ok(leadingClose > 0, 'trailing actions exist');
  assert.ok(
    !titlebar
      .slice(titlebar.indexOf('<div className="top-actions">'))
      .includes('props.leading'),
    'leading slot is not in the trailing actions',
  );
  const app = await readFile('apps/desktop/src/desktop-app.tsx', 'utf8');
  assert.match(app, /leading=\{/);
  const leadingProp = app.indexOf('leading={');
  const switchIndex = app.indexOf('<SegmentedControl');
  assert.ok(
    Math.abs(leadingProp - switchIndex) < 400,
    'the mode switch is passed through the leading slot',
  );
  assert.ok(
    switchIndex < app.indexOf('</WindowTitlebar>'),
    'switch inside the titlebar',
  );
});

void test('the portal rail hides the conversation list in portal mode', async () => {
  const source = await readFile('apps/desktop/src/ui/BuyerSidebar.tsx', 'utf8');
  assert.match(source, /!portal && <ConversationList/);
  assert.match(source, /data-mode={props\.mode \?\? APP_MODE\.SOLO}/);
});

void test('sharing renders no enable call outside explicit user actions', async () => {
  const source = await readFile(
    'apps/desktop/src/ui/PortalSharing.tsx',
    'utf8',
  );
  const enableRuns = source.match(/REMOTE_ACCESS_ACTION\.ENABLE/g) ?? [];
  assert.equal(enableRuns.length, 1, 'exactly one enable call site');
  const hook = await readFile('apps/desktop/src/ui/portal-shared.tsx', 'utf8');
  assert.doesNotMatch(hook, /REMOTE_ACCESS_ACTION\.ENABLE/);
  const initialEffect = hook.slice(
    hook.indexOf('useEffect(() => {'),
    hook.indexOf('}, []);'),
  );
  assert.match(initialEffect, /REMOTE_ACCESS_ACTION\.STATUS/);
});

void test('the keys inventory keeps exactly the approved columns', async () => {
  const source = await readFile('apps/desktop/src/ui/PortalKeys.tsx', 'utf8');
  const headings = source.indexOf('headings={[');
  assert.notEqual(headings, -1);
  const block = source.slice(headings, source.indexOf(']}', headings));
  for (const column of [
    'Holder',
    'API key',
    'State',
    'Spending limit',
    'Actions',
  ]) {
    assert.match(block, new RegExp("'" + column + "'"), column);
  }
  assert.doesNotMatch(block, /Last use|Limit edit|Adjust/);
});

void test('key copy controls never write secrets implicitly on row render', async () => {
  const source = await readFile('apps/desktop/src/ui/PortalKeys.tsx', 'utf8');
  const rowStart = source.indexOf('function KeyRow(');
  const rowEnd = source.indexOf('function EmptyKeys(', rowStart);
  const row = source.slice(rowStart, rowEnd);
  assert.doesNotMatch(row, /copyKey\(item\.id\)(?!\s*\})/);
  const masked = row.match(/copyable/g) ?? [];
  assert.ok(masked.length > 0, 'row still gates on session copyability');
});

void test('usage groups by key only and carries the no-person notice', async () => {
  const source = (
    await readFile('apps/desktop/src/ui/PortalUsage.tsx', 'utf8')
  ).replace(/\s+/g, ' ');
  assert.match(source, /grouped by key/);
  assert.match(source, /prompt or response\s+content never appears/);
  const headings = source.slice(
    source.indexOf('headings={['),
    source.indexOf(']}', source.indexOf('headings={[')),
  );
  assert.doesNotMatch(headings, /Holder|Person|Who/);
  assert.match(headings, /'Key'/);
});

void test('portal mode widens the rail into the approved labeled navigation', async () => {
  const css = await readFile('apps/desktop/src/ui/desktop-design.css', 'utf8');
  assert.match(
    css,
    /desktop-frame\[data-mode='portal'\]\s*\{[^}]*--compact-navigation-width:\s*216px/,
  );
  assert.match(css, /buyer-sidebar\[data-mode='portal'\]/);
  assert.match(
    css,
    /desktop-frame\[data-mode='portal'\]\.sidebar-collapsed\s*\{[^}]*grid-template-columns:\s*0 0/,
  );
});

void test('portal screens never blank when the buyer snapshot is unavailable', async () => {
  const keys = await readFile('apps/desktop/src/ui/PortalKeys.tsx', 'utf8');
  const usage = await readFile('apps/desktop/src/ui/PortalUsage.tsx', 'utf8');
  for (const [name, source] of [
    ['PortalKeys', keys],
    ['PortalUsage', usage],
  ] as const) {
    assert.doesNotMatch(
      source,
      /if \(!\w*(scope|snapshot)\w*\) return null/,
      name + ' must not blank on a missing snapshot',
    );
    assert.match(
      source,
      /StatePanel/,
      name + ' renders an honest unavailable state',
    );
  }
});

void test('the mode switch renders with the approved segmented control styles', async () => {
  const css = await readFile('apps/desktop/src/ui/desktop-design.css', 'utf8');
  assert.match(css, /\.pk-segmented-control\s*\{[^}]*display:\s*inline-flex/);
  assert.match(css, /\.pk-segmented-control button\[aria-checked='true'\]/);
});

void test('portal section state has a single owner in the shell', async () => {
  const portal = await readFile('apps/desktop/src/ui/Portal.tsx', 'utf8');
  assert.doesNotMatch(
    portal,
    /useState/,
    'Portal must not copy the section prop',
  );
  assert.match(portal, /onSection/);
});

void test('the remote access contract keeps its closed types and canonical routes', async () => {
  const handlers = await readFile(
    'apps/desktop/src/remote-access-handlers.ts',
    'utf8',
  );
  assert.doesNotMatch(handlers, /state:\s*string/, 'no string widening');
  assert.doesNotMatch(handlers, /as string/, 'no string cast');
  const model = await readFile(
    'apps/desktop/src/remote-access-model.ts',
    'utf8',
  );
  assert.doesNotMatch(model, /'\/v1'/, 'no second route literal');
  assert.match(handlers, /ROUTES\.agentBase/);
  assert.doesNotMatch(handlers, /'\/v1'/, 'no second route literal');
});

void test('the usage table shows real per-key tokens in and out', async () => {
  const source = (
    await readFile('apps/desktop/src/ui/PortalUsage.tsx', 'utf8')
  ).replace(/\s+/g, ' ');
  const headings = source.slice(
    source.indexOf('headings={['),
    source.indexOf(']}', source.indexOf('headings={[')),
  );
  assert.match(headings, /'Tokens in'/);
  assert.match(headings, /'Tokens out'/);
  assert.match(source, /item\.tokensIn/);
  assert.match(source, /item\.tokensOut/);
  assert.match(source, /value === undefined \? '—'/);
});

void test('the sharing bar offers the stop control its state can act on', async () => {
  const source = (
    await readFile('apps/desktop/src/ui/PortalSharing.tsx', 'utf8')
  ).replace(/\s+/g, ' ');
  assert.match(source, /className="portal-sharebar"/);
  assert.match(source, /portal-sharebar-actions/);
  assert.match(source, /remote\.run\(REMOTE_ACCESS_ACTION\.DISABLE\)/);
  assert.match(source, /className="preview-destructive"/);
});

void test('the read-only sharing state dims its controls but never its warning', async () => {
  const source = await readFile(
    'apps/desktop/src/ui/PortalSharing.tsx',
    'utf8',
  );
  assert.match(source, /data-locked=\{locked \? 'true' : undefined\}/);
  const css = await readFile('apps/desktop/src/ui/desktop-design.css', 'utf8');
  assert.match(
    css,
    /data-locked='true'\][\s\S]*?> \*:not\(\.portal-sharebar\):not\(\.pk-notice\)/,
  );
});

void test('only the informational notices can be dismissed', async () => {
  const sharing = await readFile(
    'apps/desktop/src/ui/PortalSharing.tsx',
    'utf8',
  );
  const dismissible = sharing.match(/<Notice[^>]*dismissible/g) ?? [];
  assert.equal(dismissible.length, 2, 'availability and spending only');
  const usage = await readFile('apps/desktop/src/ui/PortalUsage.tsx', 'utf8');
  assert.match(usage, /<Notice tone=\{TONE\.INFO\} dismissible>/);
});
