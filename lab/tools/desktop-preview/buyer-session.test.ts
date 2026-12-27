import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { DESKTOP } from '@gyblos/desktop/window-chrome';

import { buildPreview } from './build';
import { probePreview } from './probe-preview';

void test('buyer account preview asks before linking and supports both sign-out scopes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-session-preview-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const result = await probePreview({
    root,
    dist: await buildPreview(join(root, 'dist')),
    source: await readFile(
      new URL('./check-buyer-session.ts', import.meta.url),
      'utf8',
    ),
    invoke: 'walkBuyerSession()',
    params: { screen: 'settings', account: 'new' },
    width: DESKTOP.MIN_WIDTH,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.passed, 'ok');
});
