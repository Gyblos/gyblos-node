import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';

const ROOT = resolve(import.meta.dirname, '../apps/desktop/src');
const DISCLOSURE = 'ui/TurnActivity.tsx';
const sources = globSync('**/*.{ts,tsx}', { cwd: ROOT }).map((path) => ({
  path: path.replaceAll('\\', '/'),
  text: readFileSync(resolve(ROOT, path), 'utf8'),
}));

void test('DESIGN.md: only the icon catalog imports Hugeicons', () => {
  assert.deepEqual(
    sources
      .filter(({ text }) => /@hugeicons|@phosphor-icons/.test(text))
      .map(({ path }) => path),
    ['ui/Icons.tsx'],
  );
});

void test('only the activity of an answer may fold; every other screen keeps its content visible', () => {
  assert.deepEqual(
    sources
      .filter(({ text }) => /<(?:details|summary)\b/.test(text))
      .map(({ path }) => path),
    [DISCLOSURE],
  );
});
