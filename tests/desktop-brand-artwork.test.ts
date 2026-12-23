import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { DESKTOP } from '@gyblos/desktop/constants';

const ROOT = new URL('../apps/desktop/', import.meta.url);
const BRAND = 'public/assets/brand/';
const DOCS_ICON = new URL('../apps/docs/public/favicon.svg', import.meta.url);
const EXPLORER_ICON = new URL('../apps/explorer/app/icon.svg', import.meta.url);
const read = (file: string) => readFile(new URL(file, ROOT));

void test('the desktop logo files match the hashes recorded for brand kit 4.0.0', async () => {
  const sources: {
    kitVersion: string;
    assets: { file: string; sha256: string }[];
  } = JSON.parse((await read(BRAND + 'sources.json')).toString('utf8'));
  assert.equal(sources.kitVersion, '4.0.0');
  assert.deepEqual(sources.assets.map((asset) => asset.file).sort(), [
    BRAND + 'gyblos-icon.png',
    BRAND + 'vortex.png',
    'public/assets/startup-mark-dark.svg',
    'public/assets/startup-mark-light.svg',
    'resources/gyblos.icns',
    'resources/gyblos.png',
  ]);
  for (const asset of sources.assets)
    assert.equal(
      createHash('sha256')
        .update(await read(asset.file))
        .digest('hex'),
      asset.sha256,
      asset.file,
    );
});

void test('both themes draw the vortex and both app icons are one file', async () => {
  for (const theme of ['dark', 'light'])
    assert.match(
      (await read(`public/assets/startup-mark-${theme}.svg`)).toString('utf8'),
      /<title>Gyblos 01 primary/,
    );
  assert.deepEqual(
    await read('public/' + DESKTOP.ICON_FILE),
    await read('resources/gyblos.png'),
  );
});

void test('System status draws no logo behind the node drawing', async () => {
  const css = await read('src/ui/desktop-design.css');
  assert.doesNotMatch(css.toString('utf8'), /assets\/brand\//);
});

void test('the docs site and the Explorer share one browser icon', async () => {
  assert.deepEqual(await readFile(DOCS_ICON), await readFile(EXPLORER_ICON));
});
