import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { DOC_SOURCES, trackedFiles } from '../tooling/docs-repository';

const ROOT = join(import.meta.dirname, '..');
const PR_NUMBER =
  /\bPRs? #\d+|\bpull requests? #\d+|Gyblos\/gyblos-node\/pull\/\d+/i;

void test('docs: the pull request pattern spares issue, upstream and standard references', () => {
  for (const allowed of [
    'Issue #1469 tracks it.',
    'proposed in x402-foundation/x402#4166 and draft PR',
    'the scripts of UTS #31',
  ])
    assert.doesNotMatch(allowed, PR_NUMBER, allowed);
  for (const planted of [
    'rides out 429s (PR #499)',
    'see pull request #12',
    'https://github.com/Gyblos/gyblos-node/pull/7',
  ])
    assert.match(planted, PR_NUMBER, planted);
});

void test('docs: repository and site docs name issues, never pull request numbers', async () => {
  const sources = trackedFiles(ROOT).filter(
    (path) =>
      DOC_SOURCES.test(path) || path.startsWith('apps/docs/content/docs/'),
  );
  assert.ok(sources.length > 100);
  for (const path of sources) {
    const lines = (await readFile(join(ROOT, path), 'utf8')).split('\n');
    for (const [index, line] of lines.entries())
      assert.doesNotMatch(line, PR_NUMBER, `${path}:${index + 1}`);
  }
});
