import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { DESKTOP } from '@gyblos/desktop/window-chrome';

import { buildPreview } from '../../lab/tools/desktop-preview/build';
import {
  PREVIEW_EXHAUSTED,
  PREVIEW_POOL,
} from '../../lab/tools/desktop-preview/constants';
import { render } from '../../lab/tools/desktop-preview/preview-render';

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

void test('the Channels tab lists every pool channel with its state and no action unless one is needed', async () => {
  const html = await channels({ [PREVIEW_POOL.QUERY]: PREVIEW_POOL.SEVERAL });
  assert.match(html, /4 of 5 channels in use/);
  for (const state of ['Open', 'Ends soon', 'Opening'])
    assert.match(html, new RegExp('>' + state + '<'));
  assert.doesNotMatch(html, /Recover|Close channel|Expired/);
});

void test('ended channels return their deposit on their own', async () => {
  const html = await channels({
    [PREVIEW_POOL.QUERY]: PREVIEW_POOL.RETURNING,
  });
  assert.match(html, /Returns 0\.42 USDC soon/);
  assert.match(html, /Returning 0\.42 USDC/);
  assert.match(html, /Returned 0\.75 USDC/);
  assert.match(html, /Ended 3 min ago/);
  assert.doesNotMatch(html, /Recover/);
});

void test('only a return that lacks SOL offers Recover', async () => {
  const html = await channels({ [PREVIEW_POOL.QUERY]: PREVIEW_POOL.ACTION });
  assert.match(html, /Needs SOL to return 0\.62 USDC/);
  assert.equal(html.match(/>Recover</g)?.length, 1);
  const dialog = await channels({
    [PREVIEW_POOL.QUERY]: PREVIEW_POOL.ACTION,
    review: PREVIEW_POOL.REVIEW_RECOVER,
  });
  assert.match(dialog, /Return 0\.62 USDC/);
  assert.match(dialog, /Add SOL/);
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
