import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { CHANNEL_ROWS, CHANNEL_VIEW } from '@gyblos/desktop/channel-rows';
import { DESKTOP } from '@gyblos/desktop/window-chrome';
import { X402_ACTION } from '@gyblos/desktop/x402-model';

import { buildPreview } from '../../lab/tools/desktop-preview/build';
import {
  PREVIEW_EXHAUSTED,
  PREVIEW_POOL,
  PREVIEW_REPORT_BUG,
} from '../../lab/tools/desktop-preview/constants';
import { render } from '../../lab/tools/desktop-preview/preview-render';
import { probePreview } from '../../lab/tools/desktop-preview/probe-preview';

const CLEANUP_RETRIES = 10;
const CLEANUP_RETRY_MS = 100;

let root = '';
let dist = '';
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'gyblos-channels-'));
  dist = await buildPreview(join(root, 'dist'));
});
after(async () => {
  if (root)
    await rm(root, {
      recursive: true,
      force: true,
      maxRetries: CLEANUP_RETRIES,
      retryDelay: CLEANUP_RETRY_MS,
    });
});

let serial = 0;
async function channels(params: Record<string, string>) {
  const url = pathToFileURL(join(dist, 'index.html'));
  url.search = new URLSearchParams({
    screen: 'payments',
    tab: 'channels',
    ...params,
  }).toString();
  return render(join(root, 'browser-' + serial++), url, DESKTOP.MIN_WIDTH);
}

void test('the Channels tab lists every pool channel with its state and offers Close only on open channels', async () => {
  const html = await channels({ [PREVIEW_POOL.QUERY]: PREVIEW_POOL.SEVERAL });
  assert.match(html, /4 of 5 channels in use/);
  for (const state of ['Open', 'Ends in 8 min', 'Opening'])
    assert.match(html, new RegExp('>' + state + '<'));
  assert.equal(html.match(/>Close</g)?.length, 3);
  assert.doesNotMatch(html, /Close channel with 4f2d…9a7c/);
  assert.doesNotMatch(html, /Recover|Expired/);
});

void test('ended channels return their deposit on their own', async () => {
  const html = await channels({
    [PREVIEW_POOL.QUERY]: PREVIEW_POOL.RETURNING,
  });
  assert.match(html, /Returns 0\.42 USDC soon/);
  assert.match(html, /Returning 0\.42 USDC/);
  assert.match(html, /Returned 0\.75 USDC/);
  assert.match(html, /Ended 3 min ago/);
  assert.match(html, /Closed 1 h ago/);
  assert.doesNotMatch(html, /2d6e…b8a1/);
  assert.match(html, /Returned channels stay here for 24 hours\./);
  assert.match(
    html,
    /href="https:\/\/explorer\.gyblos\.com\/addresses\/[1-9A-HJ-NP-Za-km-z]+"[^>]*>See all channels in the Explorer</,
  );
  assert.equal(html.match(/>Close</g)?.length, 1);
  assert.doesNotMatch(html, /Recover/);
});

void test('only a return that lacks SOL offers Recover', async () => {
  const html = await channels({ [PREVIEW_POOL.QUERY]: PREVIEW_POOL.ACTION });
  assert.match(html, /Needs SOL to return 0\.62 USDC/);
  assert.equal(html.match(/>Recover</g)?.length, 1);
  assert.match(html, /It retries on its own once SOL arrives\./);
  assert.match(
    html,
    /Checking last payment: the buyer is confirming the last payment with this seller\. It resolves on its own; paid requests to that seller wait until then\./,
  );
  assert.match(
    html,
    /href="https:\/\/docs\.gyblos\.com\/en\/buyers\/desktop-app#channels"[^>]*>Learn more</,
  );
  const dialog = await channels({
    [PREVIEW_POOL.QUERY]: PREVIEW_POOL.ACTION,
    review: PREVIEW_POOL.REVIEW_RECOVER,
  });
  assert.match(dialog, /Return 0\.62 USDC/);
  assert.match(dialog, /Add SOL/);
  assert.match(dialog, /Try again only makes it retry sooner\./);
});

void test('closing a channel asks first, then shows closing, returned and no-answer states', async () => {
  const dialog = await channels({
    [PREVIEW_POOL.QUERY]: PREVIEW_POOL.SEVERAL,
    review: PREVIEW_POOL.REVIEW_CLOSE,
  });
  assert.match(dialog, /Close this channel\?/);
  assert.match(dialog, /Spent so far/);
  assert.match(dialog, /0\.75 USDC/);
  assert.match(
    dialog,
    /The seller is asked to settle now and your refund arrives right away\. If the seller doesn't answer, your wallet closes the channel on chain: the seller has 15 minutes to claim what you already spent, then the rest comes back to your wallet\. This needs a small SOL network fee\./,
  );
  assert.match(dialog, />Close channel</);
  assert.match(
    dialog,
    /<a class="ui-receipt-link" href="https:\/\/docs\.gyblos\.com\/en\/buyers\/payment-channel-settings#close-a-channel" target="_blank" rel="noreferrer">Learn more<\/a>/,
  );
  const states = await channels({ [PREVIEW_POOL.QUERY]: PREVIEW_POOL.CLOSING });
  assert.match(states, /Closing…/);
  assert.match(states, /Returned 0\.88 USDC/);
  assert.match(states, /No answer, 0\.75 USDC back in about 15 min/);
  assert.equal(states.match(/>Close</g)?.length, 1);
});

async function closeFlow(
  params: Record<string, string>,
  settled: string,
  toast: string,
) {
  const source = await readFile(
    new URL(
      '../../lab/tools/desktop-preview/check-close-channel.ts',
      import.meta.url,
    ),
    'utf8',
  );
  return probePreview({
    root,
    dist,
    source,
    invoke: `checkCloseChannel(${JSON.stringify('df01…a565')}, ${JSON.stringify(settled)}, ${JSON.stringify(toast)})`,
    params: {
      screen: 'payments',
      tab: 'channels',
      [PREVIEW_POOL.QUERY]: PREVIEW_POOL.SEVERAL,
      ...params,
    },
    width: DESKTOP.MIN_WIDTH,
  });
}

void test('a confirmed close settles and returns the rest, or falls back to the automatic return', async () => {
  assert.deepEqual(
    await closeFlow(
      {},
      'Returned 0.75 USDC',
      'Channel closed, 0.75 USDC back to your wallet',
    ),
    { passed: 'yes', error: undefined },
  );
  assert.deepEqual(
    await closeFlow(
      { [PREVIEW_POOL.CLOSE_QUERY]: PREVIEW_POOL.CLOSE_NO_ANSWER },
      'No answer, 0.75 USDC back in about 15 min',
      "The seller didn't answer. The rest of your deposit comes back in about 15 minutes",
    ),
    { passed: 'yes', error: undefined },
  );
});

void test('an empty pool and Stop mode explain themselves', async () => {
  const empty = await channels({ [PREVIEW_POOL.QUERY]: PREVIEW_POOL.EMPTY });
  assert.match(empty, /No channels yet\. Your first paid request opens one/);
  const stop = await channels({
    [PREVIEW_POOL.QUERY]: PREVIEW_POOL.SEVERAL,
    [PREVIEW_EXHAUSTED.QUERY_KEY]: PREVIEW_EXHAUSTED.STOP,
  });
  assert.match(stop, /Stop is on: no new channels open/);
  assert.match(stop, /Stop: only use my open channels/);
});

void test('Settings limits how many channels are open at once', async () => {
  const url = pathToFileURL(join(dist, 'index.html'));
  url.search = new URLSearchParams({
    screen: 'settings',
    [PREVIEW_POOL.MAX_QUERY]: '8',
  }).toString();
  const html = await render(
    join(root, 'browser-' + serial++),
    url,
    DESKTOP.MIN_WIDTH,
  );
  assert.match(html, /Most channels open at once/);
  assert.match(html, /id="max-channels"[^>]*value="8"/);
});

const REPORT_PROBE = `export async function checkReportBug(label) {
  const opened = [];
  window.open = (url) => { opened.push(String(url)); return null; };
  for (let i = 0; i < 100 && !document.querySelector('[aria-label="' + label + '"]'); i++)
    await new Promise((resolve) => setTimeout(resolve, 50));
  document.querySelector('[aria-label="' + label + '"]').click();
  document.documentElement.dataset.probePassed = encodeURIComponent(opened.join(' '));
}`;

void test('the status bar reports a bug on GitHub with the bug form and the app version', async () => {
  const result = await probePreview({
    root,
    dist,
    source: REPORT_PROBE,
    invoke: `checkReportBug(${JSON.stringify(PREVIEW_REPORT_BUG.LABEL)})`,
    params: { screen: 'payments' },
    width: DESKTOP.MIN_WIDTH,
  });
  assert.equal(result.error, undefined);
  const url = new URL(decodeURIComponent(result.passed ?? ''));
  assert.equal(url.origin + url.pathname, PREVIEW_REPORT_BUG.URL);
  assert.equal(url.searchParams.get('template'), PREVIEW_REPORT_BUG.TEMPLATE);
  assert.match(
    url.searchParams.get(PREVIEW_REPORT_BUG.VERSION_FIELD) ?? '',
    /^Gyblos desktop \d+\.\d+\.\d+/,
  );
});

void test('only the opening row offers Check status and keeps an inconclusive result retryable', async () => {
  const source = await readFile(
    new URL(
      '../../lab/tools/desktop-preview/check-opening.ts',
      import.meta.url,
    ),
    'utf8',
  );
  for (const opening of ['returned', 'unknown', 'open']) {
    assert.deepEqual(
      await probePreview({
        root,
        dist,
        source,
        invoke: `checkOpening('${opening}')`,
        params: {
          screen: 'payments',
          tab: 'channels',
          pool: 'several',
          opening,
        },
        width: opening === 'returned' ? 720 : DESKTOP.MIN_WIDTH,
      }),
      { passed: 'yes', error: undefined },
    );
  }
});

for (const scenario of [
  'slow-list',
  'poll-close',
  'poll-retry',
  'poll-success',
  'poll-failure',
  'poll-cycle',
  'poll-policy',
  'reverse',
  'cycle',
  'policy',
  'disconnect',
  'null',
  'error',
  'blocked',
]) {
  void test('desktop Billing opening review guards ' + scenario, async () => {
    const desktop = join(dist, 'desktop');
    const index = join(desktop, 'index.html');
    const html = await readFile(index, 'utf8');
    if (!html.includes('../preview.js'))
      await writeFile(
        index,
        html.replace(
          '<script type="module"',
          '<script src="../preview.js"></script><script type="module"',
        ),
      );
    const source = await readFile(
      new URL(
        '../../lab/tools/desktop-preview/check-billing-opening.ts',
        import.meta.url,
      ),
      'utf8',
    );
    const args = [
      scenario,
      X402_ACTION.REVIEW,
      CHANNEL_VIEW,
      CHANNEL_ROWS.pollMs,
    ].map((value) => JSON.stringify(value));
    assert.deepEqual(
      await probePreview({
        root,
        dist: desktop,
        source,
        invoke: 'checkBillingOpening(' + args.join(',') + ')',
        params: {},
        width: DESKTOP.MIN_WIDTH,
      }),
      { passed: 'yes', error: undefined },
    );
  });
}
