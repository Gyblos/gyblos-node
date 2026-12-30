import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';

import { requiredRecord } from '../../lab/tools/desktop-preview/devtools-socket';
import { render } from '../../lab/tools/desktop-preview/preview-render';
import { MODAL_FOCUS_PAGE as PAGE } from '../support/desktop-modal-focus-case';

const PAGE_WIDTH = 1024;
const CLEANUP_RETRIES = 10;
const CLEANUP_RETRY_MS = 100;
const page = fileURLToPath(
  new URL('../support/desktop-modal-focus-page.ts', import.meta.url),
);
const desktop = fileURLToPath(new URL('../../apps/desktop/', import.meta.url));

async function run(root: string): Promise<Record<string, unknown>> {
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
  return requiredRecord(JSON.parse(match[1]));
}

let shown: Record<string, unknown> = {};
let root = '';
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'gyblos-modal-focus-'));
  shown = await run(root);
  assert.equal(shown.failed, undefined);
});
after(async () => {
  if (root)
    await rm(root, {
      recursive: true,
      force: true,
      maxRetries: CLEANUP_RETRIES,
      retryDelay: CLEANUP_RETRY_MS,
    });
});

void test('a closed window gives the focus back only while nobody has moved it', () => {
  assert.equal(shown.closedByEscape, PAGE.MENU);
  assert.deepEqual(shown.leftAlone, { waiting: 'BODY', after: PAGE.MENU });
  assert.deepEqual(shown.writing, { waiting: 'BODY', after: PAGE.COMPOSER });
});

void test('a window that follows another takes the focus and gives it back to the first button', () => {
  assert.deepEqual(shown.inARow, { second: PAGE.SECOND, after: PAGE.MENU });
  assert.deepEqual(shown.inARowWriting, {
    second: PAGE.SECOND,
    after: PAGE.COMPOSER,
  });
});

void test('a window that opens while another leaves gives the focus back to the first button', () => {
  assert.deepEqual(shown.overlapping, { second: PAGE.APART, after: PAGE.MENU });
});

void test('Escape closes only the innermost window', () => {
  assert.deepEqual(shown.innerEscape, [PAGE.INNER]);
  assert.deepEqual(shown.outerEscape, [PAGE.OUTER]);
});

void test('a press outside closes only the innermost window', () => {
  assert.deepEqual(shown.innerBackdrop, [PAGE.INNER]);
  assert.deepEqual(shown.innerDragOut, []);
  assert.deepEqual(shown.outerBackdrop, [PAGE.OUTER]);
});
