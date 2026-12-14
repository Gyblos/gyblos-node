import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { DESKTOP } from '@gyblos/desktop/window-chrome';

import { buildPreview } from './build';
import {
  PREVIEW_CHANNELS,
  PREVIEW_CHAT_MODEL,
  PREVIEW_FAILURE,
  PREVIEW_MODEL_LIST,
  PREVIEW_PAID_REVIEW,
  PREVIEW_PAID_STATE,
  PREVIEW_PREOPEN,
  PREVIEW_WALLET_ACCESS,
} from './constants';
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
    state: PREVIEW_PAID_STATE.WALLET_LOCKED,
    sentence: 'Unlock your wallet to send this question; your draft is kept.',
    action: 'Unlock wallet',
  },
  {
    state: PREVIEW_PAID_STATE.SELLER_CANNOT_OPEN,
    sentence:
      'This seller cannot open a channel, so nothing was sent; your draft is kept.',
    action: 'Choose another seller',
  },
  {
    state: PREVIEW_PAID_STATE.NOT_ENOUGH_USDC,
    sentence:
      'Your wallet has 0.40 USDC and a channel needs 1.00 USDC; your draft is kept.',
    action: 'Copy address',
  },
  {
    state: PREVIEW_PAID_STATE.OPENING,
    sentence:
      'Opening a channel with this seller; your question is kept and sends when it is ready.',
    action: null,
  },
  {
    state: PREVIEW_PAID_STATE.CONNECTION_LOST,
    sentence: 'Lost the connection to the local buyer; your draft is kept.',
    action: 'Reconnect',
  },
  {
    state: PREVIEW_PAID_STATE.UNCERTAIN,
    sentence:
      'A payment could not be confirmed yet, so new questions wait until it is checked.',
    action: 'Review in Payments',
  },
  {
    state: PREVIEW_PAID_STATE.OS_DENIED,
    sentence:
      'Your system did not let Gyblos open the wallet at startup, so this question was not sent; your draft is kept.',
    action: 'Try again',
  },
] as const;

void test('each paid chat state names its reason in one sentence with at most one primary action', async () => {
  for (const { state, sentence, action } of PAID_STATES) {
    const html = await page({
      review: PREVIEW_PAID_REVIEW + state,
      funding: 'under',
    });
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
    [PREVIEW_WALLET_ACCESS.QUERY]: PREVIEW_WALLET_ACCESS.DENIED,
  });
  assert.match(status, /Access denied by the system/);
  assert.match(status, /Wallet access denied by the system/);
  assert.doesNotMatch(status, /Recovery required|recovery required/);
  const paid = await page({
    review: PREVIEW_PAID_REVIEW + PREVIEW_PAID_STATE.OS_DENIED,
    funding: 'under',
  });
  const at = paid.indexOf(
    'data-paid-state="' + PREVIEW_PAID_STATE.OS_DENIED + '"',
  );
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
  const loading = await rawPage(
    {
      screen: 'models',
      [PREVIEW_MODEL_LIST.QUERY]: PREVIEW_MODEL_LIST.LOADING,
    },
    1280,
  );
  assert.match(
    loading,
    new RegExp('data-model-list="' + PREVIEW_MODEL_LIST.LOADING + '"'),
  );
  assert.match(loading, /Loading models/);
  assert.doesNotMatch(loading, /No models/);
  const refreshing = await rawPage(
    {
      screen: 'models',
      [PREVIEW_MODEL_LIST.QUERY]: PREVIEW_MODEL_LIST.REFRESHING,
    },
    1280,
  );
  assert.match(
    refreshing,
    new RegExp('data-model-list="' + PREVIEW_MODEL_LIST.REFRESHING + '"'),
  );
  assert.match(refreshing, /Updating models/);
  assert.doesNotMatch(refreshing, /Loading models/);
  assert.match(refreshing, /Qwen3 4B/);
});

void test('a paid model shows its channel pre-opening in the composer, then the answers a ready channel buys', async () => {
  const opening = await page({
    [PREVIEW_CHAT_MODEL.QUERY]: PREVIEW_CHAT_MODEL.PAID,
    funding: 'ready',
    [PREVIEW_PREOPEN.QUERY]: PREVIEW_PREOPEN.OPENING,
  });
  assert.match(
    opening,
    new RegExp('data-preopen="' + PREVIEW_PREOPEN.OPENING + '"'),
  );
  assert.match(opening, /Opening channel/);
  const ready = await page({
    [PREVIEW_CHAT_MODEL.QUERY]: PREVIEW_CHAT_MODEL.PAID,
    funding: 'ready',
    [PREVIEW_PREOPEN.QUERY]: PREVIEW_PREOPEN.READY,
  });
  assert.match(
    ready,
    new RegExp('data-preopen="' + PREVIEW_PREOPEN.READY + '"'),
  );
  assert.match(ready, /Channel open · 1\.00 USDC · about 6,400 answers</);
  assert.doesNotMatch(ready, /about 6,400 answers on/);
});

void test('the channel dialog names the model and the seller price its answer count uses', async () => {
  const html = await page({
    review: PREVIEW_FAILURE.SHORT_WALLET,
    network: 'mainnet',
    [PREVIEW_CHANNELS.QUERY]: PREVIEW_CHANNELS.OFF,
    'channel-dialog': 'open',
  });
  assert.match(
    html,
    /This deposit buys about 6,400 answers on qwen3-30b-a3b at this seller's price\./,
  );
});

void test('the channel deposit setting names no answer count, because Settings has no selected model', async () => {
  const html = await rawPage({ screen: 'settings' });
  assert.match(html, /Each new channel opens with this deposit\./);
  assert.doesNotMatch(html, /about [\d,]+ answers/);
});

void test('the mockup design rules list the paid state turn and the answers helper', async () => {
  const design = await readFile(
    new URL('./DESIGN.md', import.meta.url),
    'utf8',
  );
  assert.match(design, /PreviewPaidStateTurn/);
  assert.match(design, /previewAnswers/);
});
