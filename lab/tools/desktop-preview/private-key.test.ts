import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { getBase58Decoder, getBase58Encoder } from '@solana/kit';

import { WALLET_PRIVATE_KEY } from '@gyblos/desktop/wallet-constants';
import { DESKTOP } from '@gyblos/desktop/window-chrome';

import { buildPreview } from './build';
import {
  PREVIEW_ONBOARDING,
  PREVIEW_PRIVATE_KEY,
  PREVIEW_WALLET_STATE,
} from './constants';
import { probePreview } from './probe-preview';
import { testPages } from './test-pages';

const PKCS8_ED25519_PREFIX = '302e020100300506032b657004220420';

let root = '';
let dist = '';
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'gyblos-private-key-'));
  dist = await buildPreview(join(root, 'dist'));
});
after(async () => {
  if (root) await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

const render = testPages(DESKTOP.MIN_WIDTH);
async function page(params: Record<string, string>) {
  const url = pathToFileURL(join(dist, 'index.html'));
  url.search = new URLSearchParams({
    screen: 'settings',
    ...params,
  }).toString();
  return render(url);
}

void test('the synthetic key is a 64-byte Solana secret whose public half is its address', () => {
  const bytes = getBase58Encoder().encode(PREVIEW_PRIVATE_KEY.SYNTHETIC);
  assert.equal(bytes.length, 64);
  const seed = Buffer.from(bytes.subarray(0, 32));
  const key = createPrivateKey({
    key: Buffer.concat([Buffer.from(PKCS8_ED25519_PREFIX, 'hex'), seed]),
    format: 'der',
    type: 'pkcs8',
  });
  const x = createPublicKey(key).export({ format: 'jwk' }).x ?? '';
  assert.deepEqual(
    Buffer.from(bytes.subarray(32)),
    Buffer.from(x, 'base64url'),
  );
  assert.equal(
    getBase58Decoder().decode(bytes.subarray(32)),
    PREVIEW_PRIVATE_KEY.SYNTHETIC_ADDRESS,
  );
});

void test('Settings has a Wallet section offering Show private key without the key', async () => {
  const html = await page({});
  assert.match(html, /<h2>Wallet<\/h2>/);
  for (const [heading] of html.matchAll(/<h2>.*?<\/h2>/gs))
    assert.doesNotMatch(heading, /<svg\b/);
  assert.match(html, /Private key/);
  assert.match(html, />Show private key</);
  assert.match(html, /aria-label="About the private key"/);
  assert.doesNotMatch(html, new RegExp(PREVIEW_PRIVATE_KEY.SYNTHETIC));
});

void test('the dialog shows the warning beside a red hold button and no separate warning step', async () => {
  const html = await page({
    [PREVIEW_PRIVATE_KEY.QUERY]: PREVIEW_PRIVATE_KEY.OPEN,
  });
  assert.match(html, /<dialog[^>]*open/);
  assert.ok(html.includes(WALLET_PRIVATE_KEY.WARNING));
  assert.match(html, /class="ui-button ui-button--danger ui-hold[^"]*"/);
  assert.match(html, />Hold to show key</);
  assert.match(html, /Press and hold for 1\.5 seconds\./);
  assert.match(html, /aria-describedby="[^"]+"[^>]*>[\s\S]*?Hold to show key/);
  assert.doesNotMatch(html, /Show private key\?/);
  assert.doesNotMatch(html, />Show key</);
  assert.doesNotMatch(html, new RegExp(PREVIEW_PRIVATE_KEY.SYNTHETIC));
});

void test('a locked wallet offers Unlock wallet and never shows the key', async () => {
  const html = await page({
    [PREVIEW_WALLET_STATE.QUERY]: PREVIEW_WALLET_STATE.LOCKED,
  });
  assert.match(html, /Unlock the wallet to show its key\./);
  assert.match(html, />Unlock wallet</);
  assert.doesNotMatch(html, />Show private key</);
  const forced = await page({
    [PREVIEW_WALLET_STATE.QUERY]: PREVIEW_WALLET_STATE.LOCKED,
    [PREVIEW_PRIVATE_KEY.QUERY]: PREVIEW_PRIVATE_KEY.OPEN,
  });
  assert.doesNotMatch(forced, /<dialog[^>]*open/);
  assert.doesNotMatch(forced, new RegExp(PREVIEW_PRIVATE_KEY.SYNTHETIC));
  assert.doesNotMatch(forced, />Hold to show key</);
});

void test('the design system lists the danger button and the hold button', async () => {
  const html = await page({ screen: 'design-system' });
  assert.match(html, /class="ui-button ui-button--danger ?"/);
  assert.match(html, /class="ui-button ui-button--danger ui-hold[^"]*"/);
});

async function probe(scenario: string, params: Record<string, string>) {
  const source = await readFile(
    new URL('./check-private-key.ts', import.meta.url),
    'utf8',
  );
  const result = await probePreview({
    root,
    dist,
    source,
    invoke: `checkPrivateKey(${JSON.stringify(scenario)}, ${JSON.stringify(PREVIEW_PRIVATE_KEY.SYNTHETIC)}, ${JSON.stringify(WALLET_PRIVATE_KEY.STATUS.CANCELLED)})`,
    params,
    width: DESKTOP.MIN_WIDTH,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.passed, 'yes');
}

void test('a click or an early release reveals nothing; a full hold with pointer, Space or Enter does', async () => {
  await probe('settings', { screen: 'settings' });
});

void test('the conversation Delete dialog uses the danger button', async () => {
  await probe('delete', { screen: 'chat' });
});

void test('the ready screen offers an optional key that shows only after a full hold and stays skippable', async () => {
  await probe('onboarding', {
    screen: 'chat',
    [PREVIEW_ONBOARDING.QUERY]: PREVIEW_ONBOARDING.NEW,
  });
});
