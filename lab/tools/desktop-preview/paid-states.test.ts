import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { DESKTOP } from '@gyblos/desktop/window-chrome';

import { buildPreview } from './build';
import { render } from './preview-render';

let root = '';
let dist = '';
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'gyblos-paid-states-'));
  dist = await buildPreview(join(root, 'dist'));
});
after(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

let serial = 0;
async function rawPage(
  params: Record<string, string>,
  width: number = DESKTOP.MIN_WIDTH,
) {
  const url = pathToFileURL(join(dist, 'index.html'));
  url.search = new URLSearchParams(params).toString();
  return render(join(root, 'browser-' + serial++), url, width);
}
function page(
  params: Record<string, string>,
  width: number = DESKTOP.MIN_WIDTH,
) {
  return rawPage(
    { screen: 'chat', 'connection-state': 'ready', ...params },
    width,
  );
}

const PAID_STATES = [
  {
    state: 'wallet-locked',
    sentence: 'Unlock your wallet to send this question; your draft is kept.',
    action: 'Unlock wallet',
  },
  {
    state: 'seller-cannot-open',
    sentence:
      'This seller cannot open a channel, so nothing was sent; your draft is kept.',
    action: 'Choose another seller',
  },
  {
    state: 'not-enough-usdc',
    sentence:
      'Your wallet has 0.40 USDC and a channel needs 1.00 USDC; your draft is kept.',
    action: 'Copy address',
  },
  {
    state: 'opening',
    sentence:
      'Opening a channel with this seller, about 20 seconds; your question is kept and sends when it is ready.',
    action: null,
  },
  {
    state: 'connection-lost',
    sentence: 'Lost the connection to the local buyer; your draft is kept.',
    action: 'Reconnect',
  },
  {
    state: 'uncertain',
    sentence:
      'A payment could not be confirmed yet, so new questions wait until it is checked.',
    action: 'Review in Payments',
  },
  {
    state: 'os-denied',
    sentence:
      'Your system did not let Gyblos open the wallet at startup, so this question was not sent; your draft is kept.',
    action: 'Try again',
  },
] as const;

void test('each paid chat state names its reason in one sentence with at most one primary action', async () => {
  for (const { state, sentence, action } of PAID_STATES) {
    const html = await page({ review: 'paid-' + state, funding: 'under' });
    const mark = 'data-paid-state="' + state + '"';
    const at = html.indexOf(mark);
    assert.notEqual(at, -1, state);
    const turn = html.slice(
      html.lastIndexOf('<article', at),
      html.indexOf('</article>', at),
    );
    assert.ok(turn.includes(sentence), state);
    assert.doesNotMatch(
      turn,
      /stopped this question|could not be verified/,
      state,
    );
    assert.equal(
      (turn.match(/ui-button--primary/g) ?? []).length,
      action ? 1 : 0,
      state,
    );
    if (action) assert.ok(turn.includes(action), state);
  }
});

void test('a wallet the system denied at startup is named as access, not as a recovery problem', async () => {
  const status = await rawPage({
    screen: 'chat',
    'connection-state': 'ready',
    review: 'system-status',
    'wallet-access': 'denied',
  });
  assert.match(status, /Access denied by the system/);
  assert.match(status, /Wallet access denied by the system/);
  assert.doesNotMatch(status, /Recovery required|recovery required/);
  const paid = await page({ review: 'paid-os-denied', funding: 'under' });
  const at = paid.indexOf('data-paid-state="os-denied"');
  assert.notEqual(at, -1);
  const turn = paid.slice(
    paid.lastIndexOf('<article', at),
    paid.indexOf('</article>', at),
  );
  assert.doesNotMatch(turn, /recovery/i);
});

void test('the design-system screen shows every paid chat state', async () => {
  const html = await rawPage({ screen: 'design-system' }, 1280);
  for (const { state } of PAID_STATES)
    assert.match(html, new RegExp('data-paid-state="' + state + '"'), state);
});

void test('the models list shows a loader on first load and keeps the last list while it refreshes', async () => {
  const loading = await rawPage({ screen: 'models', models: 'loading' }, 1280);
  assert.match(loading, /data-model-list="loading"/);
  assert.match(loading, /Loading models/);
  assert.doesNotMatch(loading, /No models/);
  const refreshing = await rawPage(
    { screen: 'models', models: 'refreshing' },
    1280,
  );
  assert.match(refreshing, /data-model-list="refreshing"/);
  assert.match(refreshing, /Updating models/);
  assert.doesNotMatch(refreshing, /Loading models/);
  assert.match(refreshing, /Qwen3 4B/);
});

void test('a paid model shows its channel pre-opening in the composer, then the answers a ready channel buys', async () => {
  const opening = await page({
    'chat-model': 'paid',
    funding: 'ready',
    preopen: 'opening',
  });
  assert.match(opening, /data-preopen="opening"/);
  assert.match(opening, /Opening channel/);
  const ready = await page({
    'chat-model': 'paid',
    funding: 'ready',
    preopen: 'ready',
  });
  assert.match(ready, /data-preopen="ready"/);
  assert.match(ready, /Channel open · 1\.00 USDC · about 6,400 answers/);
});

void test('the channel deposit setting says how many answers the deposit buys at the cheapest seller price', async () => {
  const html = await rawPage({ screen: 'settings' });
  assert.match(html, /about 6,400 answers/);
});

void test('the mockup design rules list the paid state turn and the answers helper', async () => {
  const design = await readFile(
    new URL('./DESIGN.md', import.meta.url),
    'utf8',
  );
  assert.match(design, /PreviewPaidStateTurn/);
  assert.match(design, /previewAnswers/);
});
