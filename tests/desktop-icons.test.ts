import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';

const root = 'apps/desktop/src';
const catalog = root + '/ui/Icons.tsx';

async function sources() {
  const names = await readdir(root, { recursive: true });
  return Promise.all(
    names
      .filter((name) => /\.tsx?$/.test(name))
      .map(async (name) => ({
        name,
        text: await readFile(root + '/' + name, 'utf8'),
      })),
  );
}

void test('the app draws every icon from its Hugeicons catalog', async () => {
  const manifest = await readFile('apps/desktop/package.json', 'utf8');
  assert.doesNotMatch(manifest, /phosphor/);
  assert.match(manifest, /"@hugeicons\/core-free-icons": "4\.5\.0"/);
  for (const { name, text } of await sources()) {
    assert.doesNotMatch(text, /@phosphor-icons/, name);
    if (name !== 'ui/Icons.tsx') assert.doesNotMatch(text, /@hugeicons/, name);
  }
});

void test('every icon in the catalog is on a screen of the app', async () => {
  const names = [
    ...(await readFile(catalog, 'utf8')).matchAll(
      /export const (\w+) = icon\(/g,
    ),
  ].flatMap(([, name]) => (name ? [name] : []));
  assert.ok(names.length > 50);
  const used = new Set(
    (await sources()).flatMap(({ text }) =>
      [...text.matchAll(/import\s*\{([^}]*)\}\s*from\s*'\.[^']*\/Icons'/g)]
        .flatMap(([, list = '']) => list.split(','))
        .map((item) => item.trim().split(' as ')[0] ?? ''),
    ),
  );
  assert.deepEqual(
    names.filter((name) => !used.has(name)),
    [],
  );
});
