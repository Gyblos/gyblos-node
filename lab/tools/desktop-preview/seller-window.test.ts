import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { buildPreview } from './build';
import { probePreview } from './probe-preview';

const WIDE = 1200;

let root = '';
let dist = '';
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'gyblos-seller-window-'));
  const output = await buildPreview(join(root, 'dist'));
  dist = join(output, 'desktop');
  await copyFile(join(output, 'preview.js'), join(dist, 'preview.js'));
  const entry = join(dist, 'index.html');
  await writeFile(
    entry,
    (await readFile(entry, 'utf8')).replace(
      '<script type="module"',
      '<script src="./preview.js"></script><script type="module"',
    ),
  );
});
after(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

async function probe(scenario: string) {
  const result = await probePreview({
    root,
    dist,
    source: await readFile(
      new URL('./check-seller-window.ts', import.meta.url),
      'utf8',
    ),
    invoke: `checkSellerWindow(window.desktopCatalog, '${scenario}')`,
    params: {
      screen: 'chat',
      'connection-state': 'ready',
      funding: 'ready',
      'seller-budget': 'ready',
    },
    width: WIDE,
  });
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.passed, 'yes');
}

void test('the sellers window keeps the offer picked by hand when its list is empty for a moment', () =>
  probe('by-hand'));

void test('the sellers window never comes back with a paid offer in place of the free one', () =>
  probe('free-left'));
