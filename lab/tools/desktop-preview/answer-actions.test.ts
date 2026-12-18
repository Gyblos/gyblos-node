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
  if (root) await rm(root, { recursive: true, force: true });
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

void test('answer action buttons are 28 px in the shipped compact density', async () => {
  const result = await probe(WIDE, "checkAnswerActions('size')");
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.passed, 'yes');
});

void test('a disabled answer action on the latest answer stays dimmed', async () => {
  const result = await probe(WIDE, "checkAnswerActions('disabled')");
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.passed, 'yes');
});

void test('wide answers show their actions on hover or focus, and the latest answer keeps them', async () => {
  const result = await probe(WIDE, "checkAnswerActions('reveal')");
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.passed, 'yes');
});

void test('narrow layouts keep the answer actions visible', async () => {
  const result = await probe(NARROW, "checkAnswerActions('narrow')");
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.passed, 'yes');
});
