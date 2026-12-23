import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';

import { transformBrand } from '../../lab/tools/desktop-preview/brand-build';

const DOT = '\u00b7';
const mockup = 'lab/tools/desktop-preview/';
const files = async (folder: string, extension: RegExp) =>
  (await readdir(folder, { recursive: true }))
    .filter((name) => extension.test(name))
    .map((name) => folder + name);

void test('no mockup view, style or fixture separates text with a middle dot', async () => {
  for (const file of await files(mockup, /^(?!dist).*\.(?:preview|css)$/))
    assert.ok(!(await readFile(file, 'utf8')).includes(DOT), file);
});

void test('the shipped renderer reaches the mockup without middle dots', async () => {
  for (const file of await files('apps/desktop/src/', /\.(?:tsx?|css)$/)) {
    const source = await readFile(file, 'utf8');
    const composed = transformBrand(source, file, 'apps/desktop') ?? source;
    assert.ok(!composed.includes(DOT), file);
  }
});
