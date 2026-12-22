// Protects the explorer's icons: they all come from Hugeicons, pages take them from one catalog
// (components/icons.ts), and one drawing never stands for two things.
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

const ROOT = resolve(import.meta.dirname, '../apps/explorer');
const CATALOG = 'components/icons.ts';
const DRAWINGS = '@hugeicons/core-free-icons/';
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const published = new Set(
  (
    JSON.parse(read('registry.json')) as {
      items: { files?: { path: string }[] }[];
    }
  ).items.flatMap((item) => (item.files ?? []).map((file) => file.path)),
);

void test('every icon comes from Hugeicons, through the catalog unless the file is published', () => {
  const files = globSync('{app,boardui,components}/**/*.{ts,tsx}', {
    cwd: ROOT,
  });
  assert.ok(files.length > 0);
  for (const path of files) {
    const source = read(path);
    assert.doesNotMatch(source, /from '(?:lucide-react|@remixicon\/)/, path);
    if (path !== CATALOG && !published.has(path))
      assert.ok(!source.includes(DRAWINGS), `${path} skips the catalog`);
  }
  assert.doesNotMatch(read('package.json'), /lucide-react|@remixicon\//);
});

void test('one drawing stands for one thing', () => {
  const drawings = [
    ...read(CATALOG).matchAll(/@hugeicons\/core-free-icons\/(\w+)'/g),
  ].map(([, name]) => name);
  assert.ok(drawings.length > 0);
  assert.deepEqual(
    drawings.filter((name, index) => drawings.indexOf(name) !== index),
    [],
  );
});
