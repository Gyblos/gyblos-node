import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { DESKTOP } from '@gyblos/desktop/window-chrome';

import { buildPreview } from '../../lab/tools/desktop-preview/build';
import { probePreview } from '../../lab/tools/desktop-preview/probe-preview';

let root = '';
let shipped = '';
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'gyblos-first-key-'));
  const dist = await buildPreview(join(root, 'dist'));
  shipped = join(dist, 'desktop');
  await copyFile(join(dist, 'preview.js'), join(shipped, 'preview.js'));
  const entry = join(shipped, 'index.html');
  const html = await readFile(entry, 'utf8');
  await writeFile(
    entry,
    html.replace(
      '<script type="module"',
      '<script src="./preview.js"></script><script type="module"',
    ),
  );
});
after(async () => {
  if (root) await rm(root, { recursive: true, force: true, maxRetries: 10 });
});

void test('the app opens on API keys, creates a masked first key and hands it to the chosen tool', async () => {
  const result = await probePreview({
    root,
    dist: shipped,
    source: await readFile(
      'lab/tools/desktop-preview/check-first-key.ts',
      'utf8',
    ),
    invoke: 'checkFirstKey()',
    params: { keys: 'empty', 'connection-state': 'ready' },
    width: DESKTOP.MIN_WIDTH,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.passed, 'first-key');
});

void test('API keys closes an abandoned creation, forgets a key of another buyer and explains why creating is unavailable', async () => {
  const result = await probePreview({
    root,
    dist: shipped,
    source: await readFile(
      'lab/tools/desktop-preview/check-key-edges.ts',
      'utf8',
    ),
    invoke: 'checkKeyEdges()',
    params: { keys: 'empty', 'connection-state': 'ready' },
    width: DESKTOP.MIN_WIDTH,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.passed, 'key-edges');
});
