import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { buildPreview } from '../../lab/tools/desktop-preview/build';
import {
  answerCostAtomic,
  approximateAnswers,
  formatApproximateAnswers,
  JOURNEY,
  JOURNEY_PRICE,
  JOURNEY_STEP,
  journeyBalanceAtomic,
  journeyFromSearch,
  journeyUsdcDetail,
} from '../../lab/tools/desktop-preview/paid-journey';
import { render } from '../../lab/tools/desktop-preview/preview-render';

const preview = new URL('../../lab/tools/desktop-preview/', import.meta.url);
const source = (path: string) => readFile(new URL(path, preview), 'utf8');

const WIDE = 1200;
let root = '';
let dist = '';
let serial = 0;
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'gyblos-paid-journey-'));
  dist = await buildPreview(join(root, 'dist'));
});
after(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});
async function journeyHtml(search: string) {
  const url = pathToFileURL(join(dist, 'index.html'));
  url.search = search;
  return render(join(root, 'browser-' + serial++), url, WIDE);
}

void test('the journey has three screens and five chat states', () => {
  assert.deepEqual(Object.values(JOURNEY).sort(), ['chat', 'pick', 'topup']);
  assert.deepEqual(Object.values(JOURNEY_STEP).sort(), [
    'answer',
    'balance',
    'empty',
    'preparing',
    'raised',
  ]);
});

void test('journey routes parse their screen, state and empty balance', () => {
  assert.equal(journeyFromSearch('?screen=chat'), null);
  assert.equal(journeyFromSearch('?screen=chat&journey=unknown'), null);
  assert.equal(
    journeyFromSearch('?screen=chat&journey=chat&step=unknown'),
    null,
  );
  assert.deepEqual(journeyFromSearch('?screen=chat&journey=topup'), {
    journey: JOURNEY.TOPUP,
    step: null,
    emptyBalance: false,
  });
  assert.deepEqual(
    journeyFromSearch('?screen=chat&journey=pick&balance=empty'),
    { journey: JOURNEY.PICK, step: null, emptyBalance: true },
  );
  assert.deepEqual(journeyFromSearch('?screen=chat&journey=chat&step=raised'), {
    journey: JOURNEY.CHAT,
    step: JOURNEY_STEP.RAISED,
    emptyBalance: false,
  });
  assert.deepEqual(journeyFromSearch('?screen=chat&journey=chat'), {
    journey: JOURNEY.CHAT,
    step: JOURNEY_STEP.ANSWER,
    emptyBalance: false,
  });
});

void test('one typical answer costs what its listed price per million tokens implies', () => {
  assert.equal(answerCostAtomic(JOURNEY_PRICE.LISTED), 280);
  assert.equal(answerCostAtomic(JOURNEY_PRICE.RAISED), 400);
});

void test('a per-answer cost shows four decimals in USDC', () => {
  assert.equal(
    journeyUsdcDetail(answerCostAtomic(JOURNEY_PRICE.LISTED)),
    '0.0003 USDC',
  );
});

void test('the top-up estimate rounds to two digits and reads as about N answers', () => {
  assert.equal(approximateAnswers(2_000_000, JOURNEY_PRICE.LISTED), 7_100);
  assert.equal(approximateAnswers(5_000_000, JOURNEY_PRICE.LISTED), 18_000);
  assert.equal(approximateAnswers(10_000_000, JOURNEY_PRICE.LISTED), 36_000);
  assert.equal(approximateAnswers(2_000_000, JOURNEY_PRICE.RAISED), 5_000);
  assert.equal(approximateAnswers(0, JOURNEY_PRICE.LISTED), 0);
  assert.equal(formatApproximateAnswers(7_100), 'about 7,100 answers');
});

void test('the journey balance is ready, low on the balance step and empty on request', () => {
  const balance = (search: string) => {
    const route = journeyFromSearch(search);
    assert.ok(route);
    return journeyBalanceAtomic(route);
  };
  assert.equal(balance('?screen=chat&journey=pick'), 2_000_000);
  assert.equal(balance('?screen=chat&journey=chat&step=balance'), 1_970_000);
  assert.equal(balance('?screen=chat&journey=pick&balance=empty'), 0);
  assert.equal(balance('?screen=chat&journey=chat&step=empty'), 0);
});

void test('the desktop shell mounts the journey on the chat screen only and hides the chat page under it', async () => {
  const build = await source('brand-build.ts');
  assert.ok(build.includes('...journey.APP_JOURNEY_REWRITES'));
  const rewrites = await source('journey-build.ts');
  assert.ok(rewrites.includes('{view === UI_VIEW.CHAT && <PreviewJourney />}'));
  assert.ok(
    rewrites.includes('hidden={view !== UI_VIEW.CHAT || previewJourneyPage()}'),
  );
});

void test('journey screens show the required copy and none of the retired paid controls', async () => {
  const kit = await source('views/PreviewKit.tsx.preview');
  const start = kit.indexOf('const JOURNEY_QUESTION = {');
  assert.ok(start > 0, 'journey block exists');
  const journey = kit.slice(start, kit.indexOf('export const PREVIEW_CATALOG'));
  for (const copy of [
    'Top up',
    'Preparing payment…',
    'formatApproximateAnswers(',
    'per Mtok',
    'Placeholder QR',
  ])
    assert.ok(journey.includes(copy), copy);
  for (const retired of [
    'Unlock wallet',
    'Use paid models',
    'Open a channel',
    'Open channel',
    'Set a limit',
    'Free models only',
    'Spending limit',
    'Continue limit',
    'Enable paid',
    'PreviewChannelDialog',
    'PaidAccessRow',
  ])
    assert.ok(!journey.includes(retired), retired);
  assert.equal(
    journey.split('<Modal').length - 1,
    2,
    'top-up and price-change are the only dialogs',
  );
});

void test('the top-up route opens over the chat page with its QR placeholder and address', async () => {
  const html = await journeyHtml('?screen=chat&journey=topup');
  assert.match(html, /data-journey="topup"/);
  assert.match(html, /Send USDC on \w+ to this wallet address/);
  assert.match(html, /Placeholder QR, not scannable/);
});

void test('the footer balance follows the journey balance on every journey route', async () => {
  const ready = await journeyHtml('?screen=chat&journey=pick');
  assert.match(ready, /2\.00 USDC available\. Open Billing/);
  const low = await journeyHtml('?screen=chat&journey=chat&step=balance');
  assert.match(low, /1\.97 USDC available\. Open Billing/);
  const empty = await journeyHtml('?screen=chat&journey=pick&balance=empty');
  assert.match(empty, /0\.00 USDC available\. Open Billing/);
});

void test('the picker marks the current model and offers a top-up on each paid row only when empty', async () => {
  const ready = await journeyHtml('?screen=chat&journey=pick');
  const readyPicker = ready.slice(ready.indexOf('preview-journey-picker'));
  assert.match(readyPicker, /role="menuitemradio" aria-checked="true"/);
  assert.doesNotMatch(readyPicker, /preview-journey-topup/);
  const css = await source('preview.css');
  assert.match(
    css,
    /\.preview-journey-row > \.dropdown-row\[aria-checked='true'\]/,
  );
  assert.match(
    css,
    /\.desktop-frame \.preview-qr \{[^}]*color: #111111;[^}]*background: #f5f5f5;/,
  );
  const empty = await journeyHtml('?screen=chat&journey=pick&balance=empty');
  const emptyPicker = empty.slice(empty.indexOf('preview-journey-picker'));
  assert.equal((emptyPicker.match(/preview-journey-topup/g) ?? []).length, 3);
});

void test('the chat journey shows one visible progress state per step', async () => {
  const preparing = await journeyHtml(
    '?screen=chat&journey=chat&step=preparing',
  );
  assert.match(preparing, /data-step="preparing"/);
  assert.match(preparing, /aria-busy="true"[^>]*>[\s\S]*?Preparing payment…/);
  const raised = await journeyHtml('?screen=chat&journey=chat&step=raised');
  assert.match(raised, /DeepSeek V4\.1 Flash costs more/);
  assert.match(raised, /Continue at new price/);
  const empty = await journeyHtml('?screen=chat&journey=chat&step=empty');
  assert.match(empty, /journey-failure/);
  assert.match(empty, /Your balance is empty\. Your draft is kept\./);
});
