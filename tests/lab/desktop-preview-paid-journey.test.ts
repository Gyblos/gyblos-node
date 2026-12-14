import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { MODEL_IDS } from '@gyblos/protocol/constants';

import { buildPreview } from '../../lab/tools/desktop-preview/build';
import { PREVIEW_FUNDING } from '../../lab/tools/desktop-preview/constants';
import * as journey from '../../lab/tools/desktop-preview/paid-journey';
import { render } from '../../lab/tools/desktop-preview/preview-render';

const preview = new URL('../../lab/tools/desktop-preview/', import.meta.url);
const source = (path: string) => readFile(new URL(path, preview), 'utf8');

const WIDE = 1200;
const DRAFT = 'Draft a release note for the desktop update.';
const RAISED = journey.JOURNEY_RAISED_PRICE;
const LLAMA: journey.JourneyModel = {
  id: 'llama-3-2-1b',
  name: 'Llama 3.2 1B',
  publisher: 'Meta',
  modelId: 'meta/llama-3.2-1b',
  seller: 'Community node',
  price: null,
  raisedPrice: null,
};
const DEEPSEEK: journey.JourneyPaidModel = {
  id: 'deepseek-v4-1-flash',
  name: 'DeepSeek V4.1 Flash',
  publisher: 'DeepSeek',
  modelId: MODEL_IDS.DEEPSEEK_V4_1_FLASH,
  seller: 'Seller 4b91…1f32',
  price: { input: 140_000, output: 280_000 },
  raisedPrice: RAISED,
};
const MODELS: readonly journey.JourneyModel[] = [LLAMA, DEEPSEEK];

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
function parse(search: string) {
  return journey.journeyFromSearch(search, MODELS);
}
function routeOf(search: string) {
  const route = parse(search);
  assert.ok(route, search);
  return route;
}
function checkedRow(html: string) {
  const picker = html.slice(html.indexOf('preview-journey-picker'));
  const start = picker.indexOf('aria-checked="true"');
  assert.ok(start > 0, 'a picker row is checked');
  return picker.slice(start, picker.indexOf('</button>', start));
}

void test('the journey has three screens, five chat steps and three balances', () => {
  assert.deepEqual(Object.values(journey.JOURNEY).sort(), [
    'chat',
    'pick',
    'topup',
  ]);
  assert.deepEqual(Object.values(journey.JOURNEY_STEP).sort(), [
    'answer',
    'kept',
    'preparing',
    'raised',
    'sent',
  ]);
  assert.deepEqual(Object.values(journey.JOURNEY_BALANCE).sort(), [
    'empty',
    'low',
    'ready',
  ]);
});

void test('journey routes parse the screen, step, balance and model they name', () => {
  assert.equal(parse('?screen=chat'), null);
  assert.equal(parse('?screen=payments&journey=topup'), null);
  assert.equal(parse('?screen=chat&journey=unknown'), null);
  assert.equal(parse('?screen=chat&journey=chat&step=unknown'), null);
  assert.equal(parse('?screen=chat&journey=chat&balance=unknown'), null);
  assert.equal(
    journey.journeyFromSearch('?screen=chat&journey=topup', []),
    null,
    'a catalog without a paid model has no journey',
  );
  assert.deepEqual(routeOf('?screen=chat&journey=topup'), {
    journey: journey.JOURNEY.TOPUP,
    step: journey.JOURNEY_STEP.ANSWER,
    balance: journey.JOURNEY_BALANCE.READY,
    model: DEEPSEEK,
  });
  assert.equal(
    routeOf('?screen=chat&journey=pick&balance=empty').balance,
    journey.JOURNEY_BALANCE.EMPTY,
  );
  assert.equal(
    routeOf('?screen=chat&journey=chat&model=unknown').model,
    DEEPSEEK,
  );
  assert.equal(
    routeOf('?screen=chat&journey=chat&model=' + LLAMA.id).model,
    LLAMA,
  );
  assert.equal(
    routeOf('?screen=chat&journey=chat&step=raised').step,
    journey.JOURNEY_STEP.RAISED,
  );
  assert.equal(
    routeOf('?screen=chat&journey=chat&step=raised&model=' + LLAMA.id).step,
    journey.JOURNEY_STEP.ANSWER,
    'a free model has no price-change listing',
  );
});

void test('a route survives its own query, so every link lands on the state it names', () => {
  const routes = [
    routeOf('?screen=chat&journey=pick&balance=empty&model=' + LLAMA.id),
    routeOf('?screen=chat&journey=chat&step=sent&balance=ready'),
    routeOf('?screen=chat&journey=chat&step=kept&balance=low'),
  ];
  for (const route of routes)
    assert.deepEqual(
      parse('?' + journey.journeyQuery(route).toString()),
      route,
    );
});

void test('choosing another model keeps the empty balance and leaves the raised dialog behind', () => {
  const empty = routeOf('?screen=chat&journey=chat&balance=empty');
  const picker = journey.journeyPickRoute(empty);
  assert.equal(picker.journey, journey.JOURNEY.PICK);
  assert.equal(picker.balance, journey.JOURNEY_BALANCE.EMPTY);
  assert.equal(journey.journeyBalanceAtomic(picker.balance), 0);
  const raised = routeOf('?screen=chat&journey=chat&step=raised');
  assert.equal(
    journey.journeyPickRoute(raised).step,
    journey.JOURNEY_STEP.ANSWER,
  );
});

void test('free models stay sendable with an empty balance and paid models are blocked', () => {
  const empty = routeOf('?screen=chat&journey=chat&balance=empty');
  assert.equal(
    journey.journeyBlocked(journey.journeyChatRoute(empty, LLAMA)),
    false,
  );
  assert.equal(
    journey.journeyBlocked(journey.journeyChatRoute(empty, DEEPSEEK)),
    true,
  );
});

void test('the price-change dialog keeps the question: accepting sends it at the new price, closing keeps it as a draft', () => {
  const raised = routeOf('?screen=chat&journey=chat&step=raised');
  const accepted = journey.journeyAcceptRaisedRoute(raised);
  assert.equal(accepted.step, journey.JOURNEY_STEP.SENT);
  assert.equal(accepted.model, raised.model);
  assert.equal(
    journey.journeyKeepDraftRoute(raised).step,
    journey.JOURNEY_STEP.KEPT,
  );
  assert.equal(journey.answerCostAtomic(RAISED), 400);
});

void test('one typical answer costs what its listed price per million tokens implies', () => {
  assert.equal(journey.answerCostAtomic(DEEPSEEK.price), 280);
  assert.equal(journey.journeyUsdcDetail(280), '0.0003 USDC');
  assert.equal(journey.journeyUsdcDetail(400), '0.0004 USDC');
});

void test('the top-up estimate rounds to two digits and reads as about N answers', () => {
  const listed = DEEPSEEK.price;
  assert.equal(journey.approximateAnswers(2_000_000, listed), 7_100);
  assert.equal(journey.approximateAnswers(5_000_000, listed), 18_000);
  assert.equal(journey.approximateAnswers(10_000_000, listed), 36_000);
  assert.equal(journey.approximateAnswers(2_000_000, RAISED), 5_000);
  assert.equal(journey.approximateAnswers(0, listed), 0);
  assert.equal(journey.formatApproximateAnswers(7_100), 'about 7,100 answers');
});

void test('the balances are ready from funding, low after one answer, and empty', () => {
  assert.equal(
    journey.journeyBalanceAtomic('ready'),
    PREVIEW_FUNDING.READY_ATOMIC,
  );
  assert.equal(journey.journeyBalanceAtomic('low'), 1_970_000);
  assert.equal(journey.journeyBalanceAtomic('empty'), 0);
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

void test('journey navigation changes only the query of the current page', async () => {
  const kit = await source('views/PreviewKit.tsx.preview');
  assert.doesNotMatch(kit, /location\.pathname/);
  assert.match(kit, /window\.location\.search = journeyQuery\(route\)/);
});

void test('the journey models come from the desktop catalog, so DeepSeek keeps its catalog price', async () => {
  const kit = await source('views/PreviewKit.tsx.preview');
  assert.match(kit, /journeyCatalogModel\(MODEL_IDS\.DEEPSEEK_V4_1_FLASH\)/);
  assert.match(
    kit,
    /input: Math\.round\(JOURNEY_DEEPSEEK\.input \* PREVIEW_FUNDING\.ATOMIC_PER_USDC\)/,
  );
});

void test('journey screens show the required copy and none of the retired paid controls', async () => {
  const kit = await source('views/PreviewKit.tsx.preview');
  const start = kit.indexOf('const JOURNEY_QUESTION = {');
  assert.ok(start > 0, 'journey block exists');
  const block = kit.slice(start, kit.indexOf('export const PREVIEW_CATALOG'));
  for (const copy of [
    'Top up',
    'Preparing payment…',
    'formatApproximateAnswers(',
    'per Mtok',
    'Placeholder QR',
    'Placeholder, not scannable',
  ])
    assert.ok(block.includes(copy), copy);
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
    assert.ok(!block.includes(retired), retired);
  assert.equal(
    block.split('<Modal').length - 1,
    2,
    'top-up and price-change are the only dialogs',
  );
});

void test('the journey styles keep the selected row, the QR colours and the failure note', async () => {
  const css = await source('preview.css');
  assert.match(
    css,
    /\.preview-journey-row > \.dropdown-row\[aria-checked='true'\]/,
  );
  assert.match(
    css,
    /\.desktop-frame \.preview-qr \{[^}]*color: #111111;[^}]*background: #f5f5f5;/,
  );
  assert.match(css, /\.desktop-frame \.preview-journey-failure \{/);
});

void test('the top-up route opens over the chat page with its QR placeholder, caption and address', async () => {
  const html = await journeyHtml('?screen=chat&journey=topup');
  assert.match(html, /data-journey="topup"/);
  assert.match(html, /Send USDC on \w+ to this wallet address/);
  assert.match(html, /aria-label="Placeholder QR, not scannable"/);
  assert.match(html, /Placeholder, not scannable<\/figcaption>/);
  assert.match(html, /class="chat-root" hidden/);
});

void test('the footer balance follows the journey on chat screens and stays on the stored balance elsewhere', async () => {
  const ready = await journeyHtml('?screen=chat&journey=pick');
  assert.match(ready, /2\.00 USDC available\. Open Billing/);
  const low = await journeyHtml('?screen=chat&journey=chat&balance=low');
  assert.match(low, /1\.97 USDC available\. Open Billing/);
  const empty = await journeyHtml('?screen=chat&journey=pick&balance=empty');
  assert.match(empty, /0\.00 USDC available\. Open Billing/);
  const payments = await journeyHtml('?screen=payments&journey=topup');
  assert.doesNotMatch(payments, /2\.00 USDC available/);
  assert.match(payments, /0\.00 USDC available/);
});

void test('the picker marks the route model with its catalog price and offers a top-up on each paid row only when empty', async () => {
  const ready = await journeyHtml('?screen=chat&journey=pick');
  const deepseek = checkedRow(ready);
  assert.match(deepseek, /DeepSeek V4\.1 Flash/);
  assert.match(deepseek, /0\.14/);
  assert.match(deepseek, /0\.28/);
  const picker = ready.slice(ready.indexOf('preview-journey-picker'));
  assert.doesNotMatch(picker, /preview-journey-topup/);
  const other = await journeyHtml(
    '?screen=chat&journey=pick&model=' + LLAMA.id,
  );
  assert.match(checkedRow(other), /Llama 3\.2 1B/);
  const empty = await journeyHtml('?screen=chat&journey=pick&balance=empty');
  const emptyPicker = empty.slice(empty.indexOf('preview-journey-picker'));
  assert.equal((emptyPicker.match(/preview-journey-topup/g) ?? []).length, 3);
});

void test('the chat states show one visible progress or price message each', async () => {
  const preparing = await journeyHtml(
    '?screen=chat&journey=chat&step=preparing',
  );
  assert.match(preparing, /data-step="preparing"/);
  assert.match(preparing, /aria-busy="true"[^>]*>[\s\S]*?Preparing payment…/);

  const raised = await journeyHtml('?screen=chat&journey=chat&step=raised');
  assert.match(raised, /DeepSeek V4\.1 Flash costs more/);
  assert.match(raised, /Continue at new price/);
  assert.match(raised, /Choose another model/);
  assert.equal(raised.split(DRAFT).length - 1, 1, 'the draft is kept');

  const kept = await journeyHtml('?screen=chat&journey=chat&step=kept');
  assert.doesNotMatch(kept, /costs more/);
  assert.equal(
    kept.split(DRAFT).length - 1,
    1,
    'the draft stays in the composer',
  );

  const sent = await journeyHtml('?screen=chat&journey=chat&step=sent');
  assert.doesNotMatch(sent, /costs more/);
  assert.equal(
    sent.split(DRAFT).length - 1,
    1,
    'the question reaches the transcript',
  );
  assert.ok(
    sent.includes('0.0004 USDC'),
    'the sent answer costs the raised price',
  );

  const empty = await journeyHtml('?screen=chat&journey=chat&balance=empty');
  assert.match(empty, /preview-journey-failure/);
  assert.match(empty, /Your balance is empty\. Your draft is kept\./);

  const free = await journeyHtml(
    '?screen=chat&journey=chat&balance=empty&model=' + LLAMA.id,
  );
  assert.doesNotMatch(free, /preview-journey-failure/);
});
