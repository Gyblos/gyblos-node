import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  PREVIEW_SIGNAL,
  previewChannelStatus,
} from '../../lab/tools/desktop-preview/channel-status';
import {
  PREVIEW_CHANNEL_STATE,
  type PreviewChannelState,
} from '../../lab/tools/desktop-preview/constants';
import { previewStyles } from '../support/desktop-preview-styles';

const root = new URL('../../lab/tools/desktop-preview/', import.meta.url);
const read = (path: string) => readFile(new URL(path, root), 'utf8');
const view = (name: string) => read('views/' + name + '.tsx.preview');
const status = (state: PreviewChannelState, endsInMinutes = 42) =>
  previewChannelStatus({ state, endsInMinutes }, '0.42 USDC', 15);

void test('a channel that is working spins, one that waits drains a ring, and a settled one stays still', () => {
  const signals = Object.values(PREVIEW_CHANNEL_STATE).map((state) => [
    state,
    status(state).signal,
  ]);
  assert.deepEqual(Object.fromEntries(signals), {
    opening: PREVIEW_SIGNAL.WORKING,
    open: PREVIEW_SIGNAL.STILL,
    expiring: PREVIEW_SIGNAL.TIME,
    expired: PREVIEW_SIGNAL.STILL,
    returning: PREVIEW_SIGNAL.WORKING,
    closed: PREVIEW_SIGNAL.NONE,
    uncertain: PREVIEW_SIGNAL.WORKING,
    'needs-sol': PREVIEW_SIGNAL.STILL,
    closing: PREVIEW_SIGNAL.WORKING,
    'no-answer': PREVIEW_SIGNAL.TIME,
  });
});

void test('only a channel that needs the buyer is amber, and only an open one is green', () => {
  for (const state of Object.values(PREVIEW_CHANNEL_STATE)) {
    const expected =
      state === PREVIEW_CHANNEL_STATE.OPEN
        ? 'success'
        : state === PREVIEW_CHANNEL_STATE.NEEDS_SOL
          ? 'warning'
          : 'neutral';
    assert.equal(status(state).tone, expected, state);
  }
});

void test('an ending channel says how long is left and its ring drains with it', () => {
  const later = status(PREVIEW_CHANNEL_STATE.EXPIRING, 30);
  const sooner = status(PREVIEW_CHANNEL_STATE.EXPIRING, 6);
  assert.equal(sooner.text, 'Ends in 6 min');
  assert.equal(later.left, 50);
  assert.equal(sooner.left, 10);
  assert.equal(status(PREVIEW_CHANNEL_STATE.EXPIRING, 600).left, 100);
});

void test('the time beside a state says when it ends or ended, once', () => {
  assert.equal(status(PREVIEW_CHANNEL_STATE.OPEN, 1430).detail, '23 h left');
  assert.equal(
    status(PREVIEW_CHANNEL_STATE.EXPIRED, -3).detail,
    'Ended 3 min ago',
  );
  assert.equal(
    status(PREVIEW_CHANNEL_STATE.CLOSED, -95).detail,
    'Closed 1 h ago',
  );
  assert.equal(status(PREVIEW_CHANNEL_STATE.EXPIRING, 8).detail, undefined);
});

void test('the channel table has no Ends column, the state cell carries the time', async () => {
  const table = await view('BillingChannels');
  assert.match(
    table,
    /HEADINGS = \['Seller', 'Model', 'Used \/ deposit', 'State'\]/,
  );
  assert.doesNotMatch(table, /label="Ends"/);
});

void test('a state is a mark and text without a box', async () => {
  const kit = await view('PreviewKit');
  assert.doesNotMatch(kit, /data-pill|\bpill\b/);
  const css = await previewStyles();
  assert.match(
    css,
    /:is\(\.pk-tag, \.ui-badge\):not\(#_\) \{[^}]*height: auto;[^}]*padding: 0;[^}]*background: none;/,
  );
  assert.match(
    css,
    /\.pk-tag:not\(#_\) \.ui-inline-spinner \{[^}]*width: 12px;/,
  );
  assert.match(css, /\.pk-time-ring \{[^}]*mask: radial-gradient\(/);
  assert.match(kit, /'conic-gradient\(currentColor ' \+ left \+ '%,/);
});

void test('a channel that just finished shows a check for two seconds', async () => {
  const kit = await view('PreviewKit');
  assert.match(kit, /const PREVIEW_DONE_MS = 2_000;/);
  assert.match(
    kit,
    /window\.setTimeout\(\(\) => setFinished\(false\), PREVIEW_DONE_MS\)/,
  );
});

void test('normal states are not announced', async () => {
  const history = await view('SpendingHistory');
  assert.doesNotMatch(history, /Confirmed|<Tag\b/);
  const payments = await view('Payments');
  assert.doesNotMatch(payments, /'Backup verified'|>Auto<\/Tag>|\? 'On'/);
  assert.match(payments, /Backup needed/);
});

void test('the model menu shows prices as text, without publisher titles, chips or a repeated balance', async () => {
  const menu = await view('ModelDropdown');
  assert.doesNotMatch(
    menu,
    /gy-publisher|gy-balance|balanceLabel|gy-tags|preview-check-circle/,
  );
  assert.match(menu, /<Check size=\{16\}/);
});

void test('metric cards carry no decorative icon and savings stay quiet', async () => {
  assert.doesNotMatch(
    await readFile('apps/desktop/src/ui/StatCard.tsx', 'utf8'),
    /preview-metric-icon|icon\?:/,
  );
  for (const name of ['Payments', 'ActivitySessions'])
    assert.doesNotMatch(await view(name), /<StatCard\b[^>]*\bicon=/, name);
  assert.doesNotMatch(
    await view('PreviewKit'),
    /className="pk-delta" data-tone=\{TONE\.SUCCESS\}/,
  );
});

void test('settings titles carry no decorative icon', async () => {
  assert.doesNotMatch(await view('Settings'), /<Section [^>]*icon=/);
  const { transformBrand } =
    await import('../../lab/tools/desktop-preview/brand-build');
  const file = 'apps/desktop/src/ui/PrivateKey.tsx';
  const composed = transformBrand(
    await readFile(file, 'utf8'),
    file,
    'apps/desktop',
  );
  assert.match(composed ?? '', /<Section title="Wallet">/);
});

void test('an answer names its model once and lists plain figures after it', async () => {
  const kit = await view('PreviewKit');
  const summary = kit.slice(
    kit.indexOf('export function PreviewResponseSummary'),
    kit.indexOf('export function PreviewChatDetails'),
  );
  assert.doesNotMatch(summary, /PreviewModelName|size=\{13\}/);
  const { transformBrand } =
    await import('../../lab/tools/desktop-preview/brand-build');
  const file = 'apps/desktop/src/ui/ChatAnswer.tsx';
  assert.match(
    transformBrand(await readFile(file, 'utf8'), file, 'apps/desktop') ?? '',
    /<AnswerModel model=\{message\.model\} \/>\}\s*\{message\.state === MESSAGE_STATE\.COMPLETE && \(\s*<PreviewResponseSummary/,
  );
});

void test('an answer shows only its model at rest and the rest on hover or focus', async () => {
  const css = await previewStyles();
  assert.match(
    css,
    /@media \(hover: hover\) \{[\s\S]*?:is\(\.preview-response-summary, \.ui-icon-button\) \{\s*opacity: 0;/,
  );
  assert.match(css, /\.chat-answer:is\(:hover, :focus-within\)/);
});
