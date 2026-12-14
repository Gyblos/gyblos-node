import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { buildPreview } from '../../lab/tools/desktop-preview/build';
import { render } from '../../lab/tools/desktop-preview/preview-render';
import { LLAMA } from './paid-journey-fixtures';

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
function checkedRow(html: string) {
  const picker = html.slice(html.indexOf('preview-journey-picker'));
  const start = picker.indexOf('aria-checked="true"');
  assert.ok(start > 0, 'a picker row is checked');
  return picker.slice(start, picker.indexOf('</button>', start));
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
