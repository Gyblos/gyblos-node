import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { DESKTOP } from '@gyblos/desktop/window-chrome';
import { X402_ACTION } from '@gyblos/desktop/x402-model';

import { buildPreview } from './build';
import {
  PREVIEW_CHANNELS,
  PREVIEW_FAILURE,
  PREVIEW_REFRESH,
} from './constants';
import { render } from './preview-render';
import { probePreview } from './probe-preview';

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

async function probe(params: Record<string, string>, invoke: string) {
  const source = await readFile(
    new URL('./check-short-wallet.ts', import.meta.url),
    'utf8',
  );
  return probePreview({
    root,
    dist,
    source,
    invoke,
    params,
    width: DESKTOP.MIN_WIDTH,
  });
}
const SEND_ACTION = JSON.stringify(X402_ACTION.SEND);

const SHORT = {
  review: PREVIEW_FAILURE.SHORT_WALLET,
  network: 'mainnet',
} as const;

void test('a short wallet shows the inline shortfall turn with the copy button and refresh action, and keeps the draft in chat', async () => {
  const html = await page(SHORT);
  const turn = /<article class="chat-answer".*?<\/article>/s.exec(html)?.[0];
  assert.ok(turn);
  assert.match(
    turn,
    /Not enough USDC to open a channel: need 1\.00, you have 0\.20 \(mainnet\)\./,
  );
  assert.match(turn, /Copy wallet address/);
  assert.doesNotMatch(turn, /Wallet address/);
  assert.doesNotMatch(turn, /aria-label="Response details"/);
  assert.doesNotMatch(turn, /Unlock wallet/);
  assert.match(turn, /Refresh balance/);
  assert.doesNotMatch(turn, /Send again/);
  assert.doesNotMatch(turn, /Review in Billing/);
  assert.match(html, /How should I handle an empty file\?/);
  assert.match(html, /chat-page/);
  assert.doesNotMatch(
    html,
    /aria-current="page"[^>]*aria-label="Billing"|aria-label="Billing"[^>]*aria-current="page"/,
  );
});

void test('wallet-state=locked is ignored and the short-wallet turn never offers Unlock wallet', async () => {
  const html = await page({ ...SHORT, 'wallet-state': 'locked' });
  const turn = /<article class="chat-answer".*?<\/article>/s.exec(html)?.[0];
  assert.ok(turn);
  assert.match(
    turn,
    /Not enough USDC to open a channel: need 1\.00, you have 0\.20 \(mainnet\)\./,
  );
  assert.match(turn, /Copy wallet address/);
  assert.doesNotMatch(html, /Unlock wallet/);
  assert.doesNotMatch(html, /Your wallet is locked/);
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
  assert.match(turn, /Refresh balance/);
  assert.doesNotMatch(turn, /Copy wallet address/);
  assert.doesNotMatch(turn, /Wallet address/);
  assert.match(html, /How should I handle an empty file\?/);
});

void test('channels=off is ignored: the short-wallet turn keeps its shortfall, copy button and refresh action', async () => {
  const html = await page({ ...SHORT, channels: 'off' });
  const turn = /<article class="chat-answer".*?<\/article>/s.exec(html)?.[0];
  assert.ok(turn);
  assert.match(
    turn,
    /Not enough USDC to open a channel: need 1\.00, you have 0\.20 \(mainnet\)\./,
  );
  assert.match(turn, /Copy wallet address/);
  assert.match(turn, /Refresh balance/);
  assert.doesNotMatch(turn, /Automatic channels are off/);
  assert.doesNotMatch(turn, /Open a channel/);
  assert.doesNotMatch(html, /<dialog[^>]*open/);
});

void test('settings has no automatic-channels switch and the deposit stays editable with channels=off', async () => {
  const on = await rawPage({ screen: 'settings' });
  assert.match(on, /Payment channels/);
  assert.doesNotMatch(on, /Open payment channels automatically/);
  assert.match(on, /Deposit per channel/);
  assert.match(on, /id="channel-deposit"[^>]*value="1"/);
  assert.doesNotMatch(on, /id="channel-deposit"[^>]*disabled/);
  const off = await rawPage({ screen: 'settings', channels: 'off' });
  assert.doesNotMatch(off, /Open payment channels automatically/);
  assert.doesNotMatch(off, /id="channel-deposit"[^>]*disabled/);
  assert.match(off, /id="channel-deposit"[^>]*value="1"/);
});

void test('the edited deposit shows its value and an out-of-range deposit shows inline validation', async () => {
  const edited = await rawPage({
    screen: 'settings',
    [PREVIEW_CHANNELS.DEPOSIT]: '0.25',
  });
  assert.match(edited, /id="channel-deposit"[^>]*aria-invalid="false"/);
  assert.match(edited, /id="channel-deposit"[^>]*value="0.25"/);
  const outOfRange = await rawPage({
    screen: 'settings',
    [PREVIEW_CHANNELS.DEPOSIT]: '2',
  });
  assert.match(outOfRange, /id="channel-deposit"[^>]*aria-invalid="true"/);
  assert.match(outOfRange, /aria-describedby="channel-deposit-error"/);
  assert.match(
    outOfRange,
    /id="channel-deposit-error" class="preview-field-error" role="alert"[^>]*>Enter an amount from 0\.01 to 1 USDC\./,
  );
  assert.match(outOfRange, /Each new channel opens with this deposit\./);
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
  assert.doesNotMatch(html, /Seller confirmation channel terms/);
  assert.doesNotMatch(html, /Use paid models/);
});

void test('the configured deposit drives the shortfall message', async () => {
  const html = await page({ ...SHORT, [PREVIEW_CHANNELS.DEPOSIT]: '0.50' });
  const turn = /<article class="chat-answer".*?<\/article>/s.exec(html)?.[0];
  assert.ok(turn);
  assert.match(
    turn,
    /Not enough USDC to open a channel: need 0\.50, you have 0\.20 \(mainnet\)\./,
  );
  assert.doesNotMatch(turn, /need 1\.00/);
});

void test('a free-model send answers normally despite the short wallet', async () => {
  const result = await probe(
    { screen: 'chat', 'connection-state': 'ready', ...SHORT },
    `checkShortWallet('free-send', 'Chat', ${SEND_ACTION})`,
  );
  assert.equal(result.error, undefined);
  assert.equal(result.passed, 'yes');
});

void test('a paid send within the configured deposit is not refused for funds', async () => {
  const result = await probe(
    {
      screen: 'chat',
      'connection-state': 'ready',
      ...SHORT,
      [PREVIEW_CHANNELS.DEPOSIT]: '0.10',
    },
    `checkShortWallet('paid-deposit', 'Chat', ${SEND_ACTION})`,
  );
  assert.equal(result.error, undefined);
  assert.equal(result.passed, 'yes');
});

void test('a valid deposit edit in Settings is kept in preview state and read by chat', async () => {
  const result = await probe(
    { screen: 'settings', 'connection-state': 'ready', ...SHORT },
    `checkShortWallet('settings-persist', 'Chat', ${SEND_ACTION})`,
  );
  assert.equal(result.error, undefined);
  assert.equal(result.passed, 'yes');
});

void test('channels=off does not stop a paid send within the deposit', async () => {
  const result = await probe(
    {
      screen: 'chat',
      'connection-state': 'ready',
      ...SHORT,
      channels: 'off',
      [PREVIEW_CHANNELS.DEPOSIT]: '0.10',
    },
    `checkShortWallet('paid-deposit', 'Chat', ${SEND_ACTION})`,
  );
  assert.equal(result.error, undefined);
  assert.equal(result.passed, 'yes');
});

void test('channel-dialog=open opens no channel dialog, even with channels=off', async () => {
  const html = await page({ ...SHORT, 'channel-dialog': 'open' });
  assert.doesNotMatch(html, /<dialog[^>]*open/);
  assert.doesNotMatch(html, /Open a channel with 4b91…1f32 for 1 USDC\?/);
  const off = await page({
    ...SHORT,
    channels: 'off',
    'channel-dialog': 'open',
  });
  assert.doesNotMatch(off, /<dialog[^>]*open/);
  assert.doesNotMatch(off, /Open a channel with 4b91…1f32 for 1 USDC\?/);
  assert.doesNotMatch(off, /Automatic channels are off/);
});

void test('a refused turn outside the short-wallet review keeps its Response details action', async () => {
  const html = await page({ review: PREVIEW_FAILURE.DECLINED });
  const turn = /<article class="chat-answer".*?<\/article>/s.exec(html)?.[0];
  assert.ok(turn);
  assert.match(turn, /aria-label="Response details"/);
});
