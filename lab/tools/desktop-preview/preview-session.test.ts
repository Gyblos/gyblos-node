import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { openPreviewSession } from './preview-render';

void test('two probes in one preview session never share saved browser state', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-preview-isolation-'));
  try {
    const page = join(root, 'index.html');
    await writeFile(
      page,
      `<div id="root"><span></span></div><script>
        document.querySelector('span').textContent = localStorage.seen || 'clean';
        localStorage.seen = 'leaked';
      </script>`,
    );
    const session = await openPreviewSession(root, 800);
    try {
      const url = pathToFileURL(page);
      assert.match(await session.render(url), /<span>clean<\/span>/);
      assert.match(await session.render(url), /<span>clean<\/span>/);
    } finally {
      await session.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
