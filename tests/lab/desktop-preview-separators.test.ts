import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';

import { transformBrand } from '../../lab/tools/desktop-preview/brand-build';
import { withoutMiddleDots } from '../../lab/tools/desktop-preview/separators-build';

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

void test('a removed dot becomes a comma, a sentence or a unit that reads on its own', () => {
  const read = (text: string) =>
    withoutMiddleDots(text.replaceAll('|', DOT)).replace(/\s+/g, ' ');
  assert.equal(read("'Available | USDC'"), "'Available USDC'");
  assert.equal(read("'In open channels | USDC'"), "'USDC in open channels'");
  assert.equal(
    read("'Enter to send | Shift+Enter for a new line'"),
    "'Enter to send, Shift+Enter for a new line'",
  );
  assert.equal(
    read("'This computer | Keep Gyblos open.'"),
    "'This computer. Keep Gyblos open.'",
  );
  assert.equal(
    read("title + ' | Managed in Settings'"),
    "title + ', managed in Settings'",
  );
});
