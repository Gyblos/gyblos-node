import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { buildPreview } from './build';
import { probePreview } from './probe-preview';

const WIDE = 1200;
const NARROW = 720;

let root = '';
let dist = '';
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'gyblos-answer-actions-'));
  dist = await buildPreview(join(root, 'dist'));
});
after(async () => {
  if (root) await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

async function probe(
  width: number,
  invoke: string,
  params: Record<string, string> = {},
) {
  const source = await readFile(
    new URL('./check-answer-actions.ts', import.meta.url),
    'utf8',
  );
  return probePreview({
    root,
    dist,
    source,
    invoke,
    params: { screen: 'chat', ...params },
    width,
  });
}

void test('every answer names the model that answered it with its lab mark', async () => {
  const result = await probe(WIDE, "checkAnswerActions('label')");
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.passed, 'yes');
});

void test('answer action buttons are 24 px', async () => {
  const result = await probe(WIDE, "checkAnswerActions('size')");
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.passed, 'yes');
});

void test('a disabled answer action on the latest answer stays dimmed', async () => {
  const result = await probe(WIDE, "checkAnswerActions('disabled')");
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.passed, 'yes');
});

void test('an answer shows only its model at rest and reveals the rest on focus', async () => {
  const result = await probe(WIDE, "checkAnswerActions('reveal')");
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.passed, 'yes');
});

void test('a narrow answer also shows only its model at rest', async () => {
  const result = await probe(NARROW, "checkAnswerActions('reveal')");
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.passed, 'yes');
});

void test('two text buttons under an answer keep the approved space between them', async () => {
  const result = await probe(WIDE, "checkAnswerActions('spacing')", {
    review: 'channel-unconfirmed',
  });
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.passed, 'yes');
});

void test('a held Enter keeps the draft in the rendered app and one press sends it', async () => {
  const result = await probe(WIDE, "checkAnswerActions('held-enter')");
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.passed, 'yes');
});
