import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { buildPreview } from '../../lab/tools/desktop-preview/build';
import { render } from '../../lab/tools/desktop-preview/preview-render';
import { DEEPSEEK, LLAMA } from './paid-journey-fixtures';

const preview = new URL('../../lab/tools/desktop-preview/', import.meta.url);
const source = (path: string) => readFile(new URL(path, preview), 'utf8');

const WIDE = 1200;
const DRAFT = 'Draft a release note for the desktop update.';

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
function journeyMain(html: string) {
  const start = html.indexOf('data-journey=');
  assert.ok(start > 0, 'the journey page renders');
  return html.slice(start, html.indexOf('</main>', start));
}
function row(html: string, name: string) {
  const main = journeyMain(html);
  const start = main.indexOf('data-model-row="' + name + '"');
  assert.ok(start > 0, name + ' is listed in the model dropdown');
  return main.slice(start, main.indexOf('</button>', start));
}
function dropdownTag(html: string) {
  const main = journeyMain(html);
  const at = main.indexOf('preview-model-menu');
  assert.ok(at > 0, 'the shared model dropdown is on the journey');
  return main.slice(main.lastIndexOf('<div', at), main.indexOf('>', at));
}
function topUps(html: string) {
  return (journeyMain(html).match(/>Top up</g) ?? []).length;
}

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

void test('the pick route opens the shared model dropdown with the balance chip, the route model checked and a top-up on paid rows only when empty', async () => {
  const ready = await journeyHtml('?screen=chat&journey=pick');
  assert.doesNotMatch(dropdownTag(ready), /inert/, 'the dropdown is open');
  const main = journeyMain(ready);
  const chip = main.slice(
    main.indexOf('class="gy-balance"'),
    main.indexOf('</div>', main.indexOf('class="gy-balance"')),
  );
  assert.match(chip, /2\.00 USDC/);
  const deepseek = row(ready, 'DeepSeek V4.1 Flash');
  assert.match(deepseek, /aria-checked="true"/);
  assert.match(deepseek, /0\.14/);
  assert.match(deepseek, /0\.28/);
  assert.equal(topUps(ready), 0);
  const other = await journeyHtml(
    '?screen=chat&journey=pick&model=' + LLAMA.id,
  );
  assert.match(row(other, 'Llama 3.2 1B'), /aria-checked="true"/);
  const empty = await journeyHtml('?screen=chat&journey=pick&balance=empty');
  assert.equal(topUps(empty), 3, 'each paid row offers Top up');
  const free = row(empty, 'Llama 3.2 1B');
  assert.doesNotMatch(free, />Top up</);
  assert.doesNotMatch(free, /disabled/, 'free rows stay selectable');
});

void test('the chat states show one visible progress or price message each', async () => {
  const preparing = await journeyHtml(
    '?screen=chat&journey=chat&step=preparing',
  );
  assert.match(preparing, /data-step="preparing"/);
  assert.match(preparing, /aria-busy="true"[^>]*>[\s\S]*?Preparing payment…/);
  assert.equal(
    preparing.split(DRAFT).length - 1,
    1,
    'the held question shows once, in the transcript',
  );
  const blockedPreparing = await journeyHtml(
    `?screen=chat&journey=chat&step=preparing&balance=empty&model=${DEEPSEEK.id}`,
  );
  assert.equal(
    blockedPreparing.split(DRAFT).length - 1,
    1,
    'the held question shows once while the channel opens with an empty balance',
  );
  assert.doesNotMatch(
    blockedPreparing,
    /Preparing payment…/,
    'an empty balance does not show a payment that cannot advance',
  );
  assert.match(
    blockedPreparing,
    /Your balance is empty\. Your draft is kept\./,
  );
  const topUpPreparing = await journeyHtml(
    `?screen=chat&journey=topup&step=preparing&balance=empty&model=${DEEPSEEK.id}`,
  );
  assert.doesNotMatch(
    topUpPreparing,
    /Preparing payment…/,
    'the spinner is not left behind the Top up dialog',
  );
  const funded = await journeyHtml(
    `?screen=chat&journey=topup&step=preparing&model=${DEEPSEEK.id}`,
  );
  assert.doesNotMatch(
    funded,
    /Preparing payment…/,
    'a funded top-up or pick route never shows a spinner that cannot advance',
  );
  const picking = await journeyHtml(
    `?screen=chat&journey=pick&step=preparing&model=${DEEPSEEK.id}`,
  );
  assert.doesNotMatch(picking, /Preparing payment…/);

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
  assert.ok(
    sent.includes('about 5,000 answers'),
    'the composer estimate follows the raised price once the answer is sent',
  );

  const empty = await journeyHtml('?screen=chat&journey=chat&balance=empty');
  assert.match(empty, /preview-journey-failure/);
  assert.match(empty, /Your balance is empty\. Your draft is kept\./);

  const free = await journeyHtml(
    '?screen=chat&journey=chat&balance=empty&model=' + LLAMA.id,
  );
  assert.doesNotMatch(free, /preview-journey-failure/);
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
  assert.match(
    kit,
    /window\.location\.search = journeyQuery\(route, new URLSearchParams\(location\.search\)\)/,
  );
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
    'PreviewJourneyPicker',
    'PickerRow',
    'preview-journey-picker',
  ])
    assert.ok(!block.includes(retired), retired);
  assert.ok(
    block.includes('<ModelDropdown'),
    'the composer uses the shared dropdown',
  );
  assert.equal(
    block.split('<Modal').length - 1,
    2,
    'top-up and price-change are the only dialogs',
  );
});

void test('the shared model dropdown takes the balance chip and the top-up action as optional props', async () => {
  const dropdown = await source('views/ModelDropdown.tsx.preview');
  assert.match(dropdown, /balanceLabel\?: string;/);
  assert.match(dropdown, /onTopUp\?\(id: string\): void;/);
});

void test('the journey styles keep the QR colours and the failure note, and drop the retired picker styles', async () => {
  const css = await source('preview.css');
  assert.doesNotMatch(
    css,
    /preview-journey-(picker|head|group|row|price|model)\b/,
  );
  assert.match(
    css,
    /\.desktop-frame \.preview-qr \{[^}]*color: #111111;[^}]*background: #f5f5f5;/,
  );
  assert.match(css, /\.desktop-frame \.preview-journey-failure \{/);
});
