import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { testPages } from './test-pages';

const render = testPages(800);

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
    const url = pathToFileURL(page);
    async function withoutExecutable() {
      const chrome = process.env.CHROME_BIN;
      try {
        process.env.CHROME_BIN = join(root, 'missing-browser');
        return await render(url);
      } finally {
        if (chrome === undefined) delete process.env.CHROME_BIN;
        else process.env.CHROME_BIN = chrome;
      }
    }
    await assert.rejects(withoutExecutable(), /Chrome failed to start/);
    assert.match(await render(url), /<span>clean<\/span>/);
    assert.match(await withoutExecutable(), /<span>clean<\/span>/);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
