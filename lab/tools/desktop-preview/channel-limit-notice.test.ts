import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { DESKTOP } from '@gyblos/desktop/window-chrome';

import { buildPreview } from './build';
import { render } from './preview-render';
import { probePreview } from './probe-preview';

let root = '';
let dist = '';
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'gyblos-channel-limit-'));
  dist = await buildPreview(join(root, 'dist'));
});
after(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

let serial = 0;
async function rawPage(params: Record<string, string>) {
  const url = pathToFileURL(join(dist, 'index.html'));
  url.search = new URLSearchParams(params).toString();
  return render(join(root, 'browser-' + serial++), url, DESKTOP.MIN_WIDTH);
}
async function probe(params: Record<string, string>, invoke: string) {
  const source = await readFile(
    new URL('./check-channel-limit.ts', import.meta.url),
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

const LIMIT = {
  screen: 'chat',
  review: 'channel-limit',
  continue: '2.5',
  funding: 'ready',
};
const OPENING = {
  screen: 'chat',
  review: 'channel-opening',
  continue: '2.5',
  funding: 'ready',
};

void test('a paid seller over the spending limit shows the limit, open channels and a raise action', async () => {
  const result = await probe(LIMIT, "checkChannelLimit('limit')");
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.passed, 'yes');
});

void test('Review channels from the limit notice opens Payments', async () => {
  const result = await probe(LIMIT, "checkChannelLimit('review')");
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.passed, 'yes');
});

void test('a channel still opening gets its own short notice, not the limit message', async () => {
  const result = await probe(OPENING, "checkChannelLimit('opening')");
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.passed, 'yes');
});

void test('the limit notice and the composer show the same open-channel amount', async () => {
  const result = await probe(LIMIT, "checkChannelLimit('consistent')");
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.passed, 'yes');
});

void test('a pool fixture does not change the limit notice channels', async () => {
  const result = await probe(
    { ...LIMIT, pool: 'several' },
    "checkChannelLimit('consistent')",
  );
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.passed, 'yes');
});

void test('the design-system screen lists the limit notice in both states', async () => {
  const html = await rawPage({ screen: 'design-system' });
  assert.match(html, /Channel spending limit reached/);
  assert.match(html, /A channel is still opening/);
});
