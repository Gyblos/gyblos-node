import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { DESKTOP } from '@gyblos/desktop/window-chrome';
import { X402_ACTION } from '@gyblos/desktop/x402-model';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { buildPreview } from './build';
import {
  PREVIEW_CONTINUE,
  PREVIEW_EXHAUSTED,
  PREVIEW_FAILURE,
} from './constants';
import { render } from './preview-render';
import { probePreview } from './probe-preview';

let root = '';
let dist = '';
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'gyblos-channel-exhausted-'));
  dist = await buildPreview(join(root, 'dist'));
});
after(async () => {
  if (root)
    await rm(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
});

let serial = 0;
async function rawPage(params: Record<string, string>) {
  const url = pathToFileURL(join(dist, 'index.html'));
  url.search = new URLSearchParams(params).toString();
  return render(join(root, 'browser-' + serial++), url, DESKTOP.MIN_WIDTH);
}
function choiceLabel(html: string, title: string) {
  return [...html.matchAll(/<label class="ui-choice">([\s\S]*?)<\/label>/g)]
    .map((match) => match[1] ?? '')
    .find((label) => label.includes(title));
}
async function probe(params: Record<string, string>, invoke: string) {
  const source = await readFile(
    new URL('./check-channel-exhausted.ts', import.meta.url),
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

const PERSIST_ARGS = `${JSON.stringify('Ask me')}, ${JSON.stringify('Continue with the same seller')}, ${JSON.stringify(PREVIEW_EXHAUSTED.ASK)}, ${JSON.stringify(PREVIEW_EXHAUSTED.CONTINUE)}, ${JSON.stringify('Chat')}, ${JSON.stringify('Settings')}, '', '', ''`;
const SEND_ARGS = `${JSON.stringify(X402_ACTION.SEND)}, ${JSON.stringify(SESSION_CODES.REPLACEMENT_REQUIRED)}`;

void test('settings offers one three-way choice, Continue by default with no limit', async () => {
  const html = await rawPage({ screen: 'settings' });
  assert.match(html, /When a channel runs out/);
  assert.match(
    html,
    /<fieldset class="ui-choice-grid preview-choice-stack" role="radiogroup" aria-label="When a channel runs out">/,
  );
  assert.ok(choiceLabel(html, 'Continue with the same seller'));
  assert.ok(choiceLabel(html, 'Ask me'));
  assert.ok(choiceLabel(html, 'Stop: only use my open channels'));
  assert.match(
    choiceLabel(html, 'Continue with the same seller') ?? '',
    /checked/,
  );
  assert.doesNotMatch(choiceLabel(html, 'Ask me') ?? '', /checked/);
  assert.doesNotMatch(
    choiceLabel(html, 'Stop: only use my open channels') ?? '',
    /checked/,
  );
  assert.match(html, /Continue limit/);
  assert.match(html, /id="continue-limit"[^>]*placeholder="No limit"/);
  assert.match(html, /id="continue-limit"[^>]*value=""/);
  assert.match(html, /id="continue-limit"[^>]*aria-invalid="false"/);
  assert.doesNotMatch(html, /id="continue-limit"[^>]*disabled/);
  assert.match(
    html,
    /Most USDC held in all open channels at once\. Your wallet balance is also a limit\./,
  );
});

void test('the choice selects Ask me or Stop and hides the unused continue limit', async () => {
  const ask = await rawPage({
    screen: 'settings',
    [PREVIEW_EXHAUSTED.QUERY_KEY]: PREVIEW_EXHAUSTED.ASK,
  });
  assert.match(choiceLabel(ask, 'Ask me') ?? '', /checked/);
  assert.doesNotMatch(
    choiceLabel(ask, 'Continue with the same seller') ?? '',
    /checked/,
  );
  assert.doesNotMatch(ask, /id="continue-limit"/);
  const stop = await rawPage({
    screen: 'settings',
    [PREVIEW_EXHAUSTED.QUERY_KEY]: PREVIEW_EXHAUSTED.STOP,
  });
  assert.match(
    choiceLabel(stop, 'Stop: only use my open channels') ?? '',
    /checked/,
  );
  assert.doesNotMatch(stop, /id="continue-limit"/);
});

void test('an edited continue limit is valid and a limit below the deposit shows the inline error', async () => {
  const edited = await rawPage({
    screen: 'settings',
    [PREVIEW_CONTINUE.QUERY]: '12',
  });
  assert.match(edited, /id="continue-limit"[^>]*value="12"/);
  assert.match(edited, /id="continue-limit"[^>]*aria-invalid="false"/);
  const short = await rawPage({
    screen: 'settings',
    [PREVIEW_CONTINUE.QUERY]: '0.5',
  });
  assert.match(short, /id="continue-limit"[^>]*aria-invalid="true"/);
  assert.match(
    short,
    /id="continue-limit-error" class="preview-field-error" role="alert"[^>]*>Enter at least 1 USDC\./,
  );
});

void test('chat notes the continuation after the answer with the configured deposit', async () => {
  const html = await rawPage({
    screen: 'chat',
    review: PREVIEW_FAILURE.CONTINUED,
    network: 'mainnet',
  });
  assert.match(
    html,
    /Continued with a new 1\.00 USDC channel with 4b91…1f32\./,
  );
  assert.match(html, /Channels open and close,/);
  const smaller = await rawPage({
    screen: 'chat',
    review: PREVIEW_FAILURE.CONTINUED,
    network: 'mainnet',
    deposit: '0.25',
  });
  assert.match(
    smaller,
    /Continued with a new 0\.25 USDC channel with 4b91…1f32\./,
  );
});

void test('chat shows the continue-limit message with raise-limit and Ask me actions', async () => {
  const html = await rawPage({
    screen: 'chat',
    review: PREVIEW_FAILURE.CONTINUE_LIMIT,
    network: 'mainnet',
  });
  assert.match(
    html,
    /Continue limit reached: your open channels already hold 5\.00 USDC, so no new channel opens with 4b91…1f32\./,
  );
  assert.match(html, /Raise limit/);
  assert.match(html, /Ask me/);
  assert.doesNotMatch(html, /Open a channel with 4b91…1f32/);
  assert.doesNotMatch(html, /Response details/);
  const declined = await rawPage({
    screen: 'chat',
    review: PREVIEW_FAILURE.DECLINED,
    network: 'mainnet',
  });
  assert.match(declined, /Response details/);
  const raised = await rawPage({
    screen: 'chat',
    review: PREVIEW_FAILURE.CONTINUE_LIMIT,
    network: 'mainnet',
    [PREVIEW_CONTINUE.QUERY]: '12',
  });
  assert.match(raised, /your open channels already hold 12\.00 USDC/);
});

void test('chat asks before a replacement channel when Ask me is selected', async () => {
  const html = await rawPage({
    screen: 'chat',
    review: PREVIEW_FAILURE.CONTINUE_LIMIT,
    network: 'mainnet',
    [PREVIEW_EXHAUSTED.QUERY_KEY]: PREVIEW_EXHAUSTED.ASK,
    'channel-dialog': 'open',
  });
  assert.match(
    html,
    /Ask me is on\. A new channel with 4b91…1f32 for 1 USDC is needed to continue\./,
  );
  assert.match(html, /Open a channel with 4b91…1f32 for 1 USDC\?/);
  assert.match(html, />Open channel</);
  assert.match(html, />Cancel</);
  assert.doesNotMatch(html, /Continue limit reached/);
});

void test('chat stops without offering a channel when Stop is selected', async () => {
  const stopped = await rawPage({
    screen: 'chat',
    review: PREVIEW_FAILURE.CONTINUE_LIMIT,
    network: 'mainnet',
    [PREVIEW_EXHAUSTED.QUERY_KEY]: PREVIEW_EXHAUSTED.STOP,
  });
  assert.match(
    stopped,
    /Stop is on: no new channels open\. Requests use only your open channels and stop when they run out\./,
  );
  assert.match(stopped, /Change setting/);
  assert.doesNotMatch(stopped, /Open a channel with 4b91…1f32/);
  const fixture = await rawPage({
    screen: 'chat',
    review: PREVIEW_FAILURE.STOP_CURRENT_CHANNEL,
    network: 'mainnet',
  });
  assert.match(fixture, /Requests use only your open channels/);
  assert.match(fixture, /Change setting/);
});

void test('Limits has no renewal editor and points to Settings', async () => {
  const html = await rawPage({
    screen: 'payments',
    tab: 'limits',
    'connection-state': 'ready',
    network: 'mainnet',
  });
  assert.doesNotMatch(html, /Automatic channel renewal/);
  assert.doesNotMatch(html, /renewal-budget/);
  assert.doesNotMatch(html, /Set budget|Manage budget|Authorize renewal/);
  assert.match(html, /When a channel runs out/);
  assert.match(html, /Continue with the same seller, managed in Settings/);
  assert.match(html, />Open Settings</);
  const limited = await rawPage({
    screen: 'payments',
    tab: 'limits',
    [PREVIEW_CONTINUE.QUERY]: '12',
  });
  assert.match(
    limited,
    /Continue with the same seller, 12\.00 USDC limit, managed in Settings/,
  );
});

void test('the choice and the limit persist across navigation and drive chat', async () => {
  const result = await probe(
    {
      screen: 'settings',
      review: PREVIEW_FAILURE.CONTINUE_LIMIT,
      'connection-state': 'ready',
      network: 'mainnet',
    },
    `checkChannelExhausted('persist', ${PERSIST_ARGS})`,
  );
  assert.equal(result.error, undefined);
  assert.equal(result.passed, 'yes');
});

void test('a paid send stops when the channel cannot continue and answers after a continuation', async () => {
  const limited = await probe(
    {
      screen: 'chat',
      review: PREVIEW_FAILURE.CONTINUE_LIMIT,
      'connection-state': 'ready',
      network: 'mainnet',
    },
    `checkChannelExhausted('paid-send', '', '', '', '', '', '', ${SEND_ARGS}, '')`,
  );
  assert.equal(limited.error, undefined);
  assert.equal(limited.passed, 'yes');
  const continued = await probe(
    {
      screen: 'chat',
      review: PREVIEW_FAILURE.CONTINUED,
      'connection-state': 'ready',
      network: 'mainnet',
    },
    `checkChannelExhausted('continued-send', '', '', '', '', '', '', ${JSON.stringify(X402_ACTION.SEND)}, '', '')`,
  );
  assert.equal(continued.error, undefined);
  assert.equal(continued.passed, 'yes');
});

void test('stop follows a changed setting instead of pinning the fixture', async () => {
  const result = await probe(
    {
      screen: 'chat',
      review: PREVIEW_FAILURE.STOP_CURRENT_CHANNEL,
      'connection-state': 'ready',
      network: 'mainnet',
    },
    `checkChannelExhausted('stop-then-ask', ${JSON.stringify('Ask me')}, '', ${JSON.stringify(PREVIEW_EXHAUSTED.ASK)}, '', ${JSON.stringify('Chat')}, ${JSON.stringify('Settings')}, '', '', '')`,
  );
  assert.equal(result.error, undefined);
  assert.equal(result.passed, 'yes');
});

void test('the continuation note stays on the turn that opened the channel', async () => {
  const result = await probe(
    {
      screen: 'chat',
      review: PREVIEW_FAILURE.CONTINUED,
      'connection-state': 'ready',
      network: 'mainnet',
    },
    `checkChannelExhausted('note-scope', '', '', '', '', '', '', '', '', ${JSON.stringify('Product launch plan')})`,
  );
  assert.equal(result.error, undefined);
  assert.equal(result.passed, 'yes');
});

void test('raising the deposit flags a saved continue limit below it', async () => {
  const result = await probe(
    {
      screen: 'settings',
      'connection-state': 'ready',
      network: 'mainnet',
    },
    `checkChannelExhausted('deposit-above-limit', '', '', '', '', '', '', '', '', '')`,
  );
  assert.equal(result.error, undefined);
  assert.equal(result.passed, 'yes');
});
