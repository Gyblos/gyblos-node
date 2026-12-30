import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';

import { render } from '../../lab/tools/desktop-preview/preview-render';
import { MODAL_FOCUS_PAGE as PAGE } from '../support/desktop-modal-focus-case';

const PAGE_WIDTH = 1024;
const CLEANUP_RETRIES = 10;
const CLEANUP_RETRY_MS = 100;
const page = fileURLToPath(
  new URL('../support/desktop-modal-focus-page.ts', import.meta.url),
);
const desktop = fileURLToPath(new URL('../../apps/desktop/', import.meta.url));

async function run(root: string): Promise<unknown> {
  const bundle = await build({
    stdin: {
      contents: [
        "import { createElement, useState } from 'react';",
        "import { createRoot } from 'react-dom/client';",
        'import { startModalFocusPage } from ' + JSON.stringify(page) + ';',
        'void startModalFocusPage({ createElement, useState, createRoot });',
      ].join('\n'),
      resolveDir: desktop,
    },
    bundle: true,
    write: false,
    format: 'iife',
    jsx: 'automatic',
    platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'error',
  });
  await writeFile(join(root, 'probe.js'), bundle.outputFiles[0]!.contents);
  const file = join(root, 'probe.html');
  await writeFile(
    file,
    '<!doctype html><meta charset="utf-8"><body><script src="./probe.js"></script></body>',
  );
  const html = await render(
    join(root, 'browser'),
    pathToFileURL(file),
    PAGE_WIDTH,
  );
  const match = new RegExp(
    'id="' + PAGE.RESULT_ID + '">(.*?)</script>',
    's',
  ).exec(html);
  assert.ok(match?.[1], 'the page finished');
  return JSON.parse(match[1]);
}

void test('a closed window gives the focus back only while nobody has moved it', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-modal-focus-'));
  t.after(() =>
    rm(root, {
      recursive: true,
      force: true,
      maxRetries: CLEANUP_RETRIES,
      retryDelay: CLEANUP_RETRY_MS,
    }),
  );
  assert.deepEqual(await run(root), {
    [PAGE.CLOSED_BY_ESCAPE]: PAGE.MENU,
    [PAGE.WHILE_WAITING]: 'BODY',
    [PAGE.LEFT_ALONE]: PAGE.MENU,
    [PAGE.WRITING]: PAGE.COMPOSER,
  });
});
