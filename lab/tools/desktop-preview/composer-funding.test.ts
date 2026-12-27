import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { DESKTOP } from '@gyblos/desktop/window-chrome';

import { buildPreview } from './build';
import { PREVIEW_FAILURE } from './constants';
import { probePreview } from './probe-preview';

let root = '';
let dist = '';
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'gyblos-composer-funding-'));
  dist = await buildPreview(join(root, 'dist'));
});
after(async () => {
  if (root) await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

async function probe(params: Record<string, string>, invoke: string) {
  const source = await readFile(
    new URL('./check-composer-funding.ts', import.meta.url),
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

const KNOWN = { screen: 'chat', funding: 'ready' };
const LIMITED = { screen: 'chat', funding: 'ready', limit: 'set' };
const BLOCKED = {
  screen: 'chat',
  funding: 'ready',
  review: PREVIEW_FAILURE.SHARED,
};
const UNKNOWN = { screen: 'chat', funding: 'unknown', channels: 'unknown' };

void test('the composer shows total, available and in-channel figures with Billing labels and no network, and no limit item without a cap', async () => {
  const result = await probe(KNOWN, "checkComposerFunding('known')");
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.passed, 'yes');
});

void test('a set cap shows its percentage in the composer', async () => {
  const result = await probe(LIMITED, "checkComposerFunding('limit')");
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.passed, 'yes');
});

void test('an unfinished payment shows Review payment instead of the percentage', async () => {
  const result = await probe(BLOCKED, "checkComposerFunding('blocked')");
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.passed, 'yes');
});

void test('the composer shows a refreshed buyer balance', async () => {
  const result = await probe(KNOWN, "checkComposerFunding('observation')");
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.passed, 'yes');
});

void test('unknown balance and channel holdings are shown as Unknown, never as 0', async () => {
  const result = await probe(UNKNOWN, "checkComposerFunding('unknown')");
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.passed, 'yes');
});

void test('an unconfigured buyer settles to Unknown without a loading placeholder', async () => {
  const result = await probe(
    { screen: 'chat', 'connection-state': 'unconfigured' },
    "checkComposerFunding('unconfigured')",
  );
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.passed, 'yes');
});

void test('loading, loaded and Unknown balances keep the composer bar and its figures at the same size and position', async () => {
  const result = await probe(KNOWN, "checkComposerFunding('stable')");
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.passed, 'yes');
});
