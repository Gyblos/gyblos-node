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

void test('the top-up dialog puts the network tag on the title row, one subtitle line and a truncated address with copy', async () => {
  const html = await journeyHtml('?screen=chat&journey=topup');
  assert.match(html, /data-journey="topup"/);
  assert.match(
    html,
    /<h2[^>]*>Top up<span class="pk-tag"[^>]*>(Testnet|Mainnet)<\/span><\/h2>/,
  );
  assert.match(html, /Send USDC to this address/);
  assert.doesNotMatch(html, /to this wallet address|Your balance updates/);
  assert.match(html, /aria-label="Placeholder QR, not scannable"/);
  assert.doesNotMatch(html, /preview-qr-figure|Placeholder, not scannable/);
  assert.match(html, /preview-topup-balance[^]*?Balance[^]*?2\.00 USDC/);
  assert.match(html, /pk-chips-segmented/);
  for (const label of ['+2 USDC', '+5 USDC', '+10 USDC'])
    assert.ok(html.includes('>' + label + '<'), label);
  assert.match(
    html,
    /about 18,000 answers · <span class="preview-model-name"><span class="model-mark"[^>]*>[\s\S]*?<\/span>DeepSeek V4\.1 Flash<\/span>/,
  );
  assert.ok(html.includes('>Gyb…Kz3<'), 'the address is middle-truncated');
  assert.ok(
    html.includes('title="GybPrev1ewWa11etExamp1eAddress7xQ9mKz3"'),
    'the full address stays in the title',
  );
  assert.match(html, /Waiting for deposit/);
  assert.match(html, /preview-topup-copy/);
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
  assert.match(raised, /Price went up/);
  assert.match(raised, /preview-price-rows/);
  assert.match(raised, /<s class="preview-price-old">\$0\.14<\/s>/);
  assert.match(raised, /class="preview-price-new">\$0\.20</);
  assert.match(raised, /\+43%/);
  assert.match(
    raised,
    /about 5,000 answers with your balance at the new price/,
  );
  assert.match(raised, /Continue at \$0\.20 \/ \$0\.40/);
  assert.match(raised, /Choose another model/);
  assert.doesNotMatch(raised, /The seller now charges|costs more/);
  assert.equal(raised.split(DRAFT).length - 1, 1, 'the draft is kept');

  const lowered = await journeyHtml('?screen=chat&journey=chat&step=lowered');
  assert.match(lowered, /−20% DeepSeek price dropped/);
  assert.match(row(lowered, DEEPSEEK.name), /0\.112/);
  assert.doesNotMatch(journeyMain(lowered), /Input per 1M \$0\.14/);
  assert.doesNotMatch(lowered, /Continue at|Price went up/);
  assert.equal(
    lowered.split(DRAFT).length - 1,
    0,
    'the note does not reopen the draft',
  );

  const kept = await journeyHtml('?screen=chat&journey=chat&step=kept');
  assert.doesNotMatch(kept, /Price went up/);
  assert.equal(
    kept.split(DRAFT).length - 1,
    1,
    'the draft stays in the composer',
  );

  const sent = await journeyHtml('?screen=chat&journey=chat&step=sent');
  assert.doesNotMatch(sent, /Price went up/);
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
  assert.match(
    block,
    /function copyJourneyAddress\(\) \{\s*return navigator\.clipboard\.writeText\(PREVIEW_ONBOARDING\.ADDRESS\)/,
  );
});

void test('the shared model dropdown takes the balance chip and the top-up action as optional props', async () => {
  const dropdown = await source('views/ModelDropdown.tsx.preview');
  assert.match(dropdown, /balanceLabel\?: string;/);
  assert.match(dropdown, /onTopUp\?\(id: string\): void;/);
});

void test('the journey styles use theme tokens for the QR and the top-up dialog, keep the failure note, and drop the retired picker styles', async () => {
  const css = await source('preview.css');
  assert.doesNotMatch(
    css,
    /preview-journey-(picker|head|group|row|price|model)\b/,
  );
  assert.match(
    css,
    /\.desktop-frame \.preview-qr \{[^}]*color: var\(--ink\);[^}]*background: var\(--raised\);/,
  );
  assert.doesNotMatch(
    css,
    /\.desktop-frame \.preview-(qr|topup|price)[^{]*\{[^}]*#[0-9a-fA-F]{3,6}\b/,
  );
  assert.match(css, /\.desktop-frame \.preview-topup-balance[^{]*\{/);
  assert.match(css, /\.desktop-frame \.preview-topup-copy[ ,]/);
  assert.match(css, /\.desktop-frame \.preview-journey-failure \{/);
});

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
function nameMarks(html: string, name: string) {
  const text = escapeRegExp(name);
  const named = new RegExp(`>(?![^<]*[Ff]avorite)[^<]*${text}<`, 'g');
  const marked = new RegExp(
    `<span class="model-mark" data-model="${text}" aria-hidden="true">(?:<span[^>]*></span>|[^<]{1})</span>(?:<[a-z][a-z0-9]*[^>]*>){0,3}${text}<`,
    'g',
  );
  const count = (pattern: RegExp) => (html.match(pattern) ?? []).length;
  return { named: count(named), marked: count(marked) };
}

void test('every model name in the journey is printed right after its lab mark', async () => {
  const deepseek = `?screen=chat&journey=chat&model=${DEEPSEEK.id}`;
  const states: [string, string][] = [
    ['?screen=chat&journey=topup', DEEPSEEK.name],
    [`${deepseek}&step=preparing`, DEEPSEEK.name],
    [`${deepseek}&step=sent`, DEEPSEEK.name],
    [`${deepseek}&step=lowered`, DEEPSEEK.name],
    [`?screen=chat&journey=chat&model=${LLAMA.id}`, LLAMA.name],
  ];
  for (const [search, name] of states) {
    const { named, marked } = nameMarks(await journeyHtml(search), name);
    assert.ok(named > 0, `${name} is shown for ${search}`);
    assert.equal(
      marked,
      named,
      `every ${name} text for ${search} has its mark`,
    );
  }
});

void test('the response summary, conversation details and paid-model dialogs name each model with its mark', async () => {
  const kit = await source('views/PreviewKit.tsx.preview');
  const funds = await source('funds-build.ts');
  const summary = kit.slice(
    kit.indexOf('export function PreviewResponseSummary'),
    kit.indexOf('export function PreviewChatDetails'),
  );
  assert.match(
    summary,
    /<strong><PreviewModelName model=\{message\.model\} \/><\/strong>/,
  );
  assert.match(
    kit,
    /<Pair label="Model" value=\{last \? <PreviewModelName model=\{last\.model\} \/> : '—'\} \/>/,
  );
  assert.match(
    kit,
    /<strong><PreviewModelName model=\{funds\.model\} \/><\/strong>/,
  );
  assert.match(
    funds,
    /lead=\{<ModelMark family=\{chatModelFamily\(paidModel\)\} name=\{paidModel\.name\} \/>\}/,
  );
  assert.match(
    funds,
    /<p className="modal-note"><PreviewModelName model=\{model\} \/> stays selected/,
  );
  assert.match(funds, /<PreviewModelName model=\{alternative\} \/> for free/);
  assert.match(
    funds,
    /<strong><PreviewModelName model=\{paidModel\} \/><\/strong>/,
  );
  assert.doesNotMatch(
    funds,
    /\{model\.name\} stays selected|\{alternative\.name\} for free/,
  );
});
