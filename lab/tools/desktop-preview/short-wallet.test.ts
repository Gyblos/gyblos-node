import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { DESKTOP } from '@gyblos/desktop/window-chrome';

import { buildPreview } from './build';
import {
  PREVIEW_CHANNELS,
  PREVIEW_FAILURE,
  PREVIEW_REFRESH,
} from './constants';
import { render } from './preview-render';

let root = '';
let dist = '';
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'gyblos-short-wallet-'));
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

const SHORT = {
  review: PREVIEW_FAILURE.SHORT_WALLET,
  network: 'mainnet',
} as const;

void test('a short wallet shows the inline shortfall turn with copy and refresh actions and keeps the draft in chat', async () => {
  const html = await page(SHORT);
  const turn = /<article class="chat-answer".*?<\/article>/s.exec(html)?.[0];
  assert.ok(turn);
  assert.match(
    turn,
    /Not enough USDC to open a channel: need 1\.00, you have 0\.20 \(mainnet\)\./,
  );
  assert.match(
    turn,
    /<button[^>]*>Copy wallet address<\/button>|Copy wallet address/,
  );
  assert.match(turn, /Refresh balance/);
  assert.doesNotMatch(turn, /Send again/);
  assert.doesNotMatch(turn, /Review in Payments/);
  assert.match(html, /How should I handle an empty file\?/);
  assert.match(html, /chat-page/);
  assert.doesNotMatch(
    html,
    /aria-current="page"[^>]*aria-label="Usage &amp; payments"|aria-label="Usage &amp; payments"[^>]*aria-current="page"/,
  );
});

void test('the checking state shows the balance spinner on the failed turn', async () => {
  const html = await page({
    ...SHORT,
    [PREVIEW_REFRESH.QUERY]: PREVIEW_REFRESH.CHECKING,
  });
  const turn = /<article class="chat-answer".*?<\/article>/s.exec(html)?.[0];
  assert.ok(turn);
  assert.match(turn, /Checking balance…/);
  assert.match(turn, /ui-inline-spinner/);
});

void test('the refreshed-enough state offers Send again for the kept draft', async () => {
  const html = await page({
    ...SHORT,
    [PREVIEW_REFRESH.QUERY]: PREVIEW_REFRESH.ENOUGH,
  });
  const turn = /<article class="chat-answer".*?<\/article>/s.exec(html)?.[0];
  assert.ok(turn);
  assert.match(turn, /Balance refreshed: 2\.00 USDC \(mainnet\)/);
  assert.match(turn, /Send again/);
  assert.match(turn, /Copy wallet address/);
  assert.match(html, /How should I handle an empty file\?/);
});

void test('the switch-off state reports automatic channels are off with channel and settings actions', async () => {
  const html = await page({
    ...SHORT,
    [PREVIEW_CHANNELS.QUERY]: PREVIEW_CHANNELS.OFF,
  });
  const turn = /<article class="chat-answer".*?<\/article>/s.exec(html)?.[0];
  assert.ok(turn);
  assert.match(turn, /Automatic channels are off/);
  assert.match(turn, /Open a channel/);
  assert.match(turn, /Go to Settings/);
  assert.doesNotMatch(turn, /Not enough USDC to open a channel/);
});

void test('settings shows the automatic-channels switch in its own section, on by default and off with channels=off', async () => {
  const on = await rawPage({ screen: 'settings' });
  assert.match(on, /Payment channels/);
  assert.match(on, /Open payment channels automatically/);
  assert.match(on, /1 USDC deposit/);
  assert.match(on, /role="switch"[^>]*aria-checked="true"/);
  const off = await rawPage({
    screen: 'settings',
    [PREVIEW_CHANNELS.QUERY]: PREVIEW_CHANNELS.OFF,
  });
  assert.match(off, /role="switch"[^>]*aria-checked="false"/);
});

void test('the design-system screen shows the short-wallet turn component', async () => {
  const html = await rawPage({ screen: 'design-system' }, 1280);
  assert.match(html, /Short-wallet failed turn/);
  assert.match(
    html,
    /Not enough USDC to open a channel: need 1\.00, you have 0\.20 \(mainnet\)\./,
  );
  assert.match(html, /Copy wallet address/);
  assert.match(html, /Refresh balance/);
});
