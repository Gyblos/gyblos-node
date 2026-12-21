import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { isRecord } from './boundaries/graph';

const ROOT = join(import.meta.dirname, '..');
const ENQUEUE_SCRIPT = 'pnpm merge-queue:enqueue';
const ENQUEUE_COMMAND = 'node --import tsx tooling/merge-queue-enqueue-cli.ts';
const DOCS = [
  'docs/repository-maintenance.md',
  '.agents/skills/gyblos-pr-workflow/SKILL.md',
  'docs/adr/0042-develop-merge-queue.md',
];

function read(path: string): string {
  return readFileSync(join(ROOT, path), 'utf8');
}

void test('merge queue docs: each place that joins the queue names the enqueue script', () => {
  for (const path of DOCS) {
    assert.ok(
      read(path).includes(ENQUEUE_SCRIPT),
      `${path} must name ${ENQUEUE_SCRIPT}`,
    );
  }
});

void test('merge queue docs: gh pr merge appears only for main, never with --auto', () => {
  for (const path of DOCS) {
    for (const line of read(path).split('\n')) {
      if (!line.includes('gh pr merge')) continue;
      assert.match(
        line,
        /\bmain\b/,
        `${path} uses gh pr merge outside main: ${line.trim()}`,
      );
      assert.doesNotMatch(
        line,
        /--auto\b/,
        `${path} enables auto-merge: ${line.trim()}`,
      );
    }
  }
});

void test('merge queue docs: the script name is defined as the enqueue CLI', () => {
  const manifest: unknown = JSON.parse(read('package.json'));
  assert.ok(isRecord(manifest), 'package.json is not an object');
  const scripts = manifest.scripts;
  assert.ok(isRecord(scripts), 'package.json has no scripts');
  assert.equal(scripts['merge-queue:enqueue'], ENQUEUE_COMMAND);
});
