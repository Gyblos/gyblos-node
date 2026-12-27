import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';

import { NO_SPENDING_CAP_ATOMIC } from '@gyblos/config/batch-session';

import { render } from '../../lab/tools/desktop-preview/preview-render';
import { CONTINUE_LIMIT_PAGE } from '../support/desktop-continue-limit-case';

const PAGE_WIDTH = 1024;
const CLEANUP_RETRIES = 10;
const CLEANUP_RETRY_MS = 100;
const page = fileURLToPath(
  new URL('../support/desktop-continue-limit-page.ts', import.meta.url),
);
const desktop = fileURLToPath(new URL('../../apps/desktop/', import.meta.url));

async function run(root: string): Promise<unknown> {
  const stub = join(root, 'node-stub.cjs');
  await writeFile(stub, 'module.exports = {};');
  const bundle = await build({
    stdin: {
      contents: [
        "import { createElement, useState } from 'react';",
        "import { createRoot } from 'react-dom/client';",
        'import { startContinueLimitPage } from ' + JSON.stringify(page) + ';',
        'void startContinueLimitPage({ createElement, useState, createRoot });',
      ].join('\n'),
      resolveDir: desktop,
    },
    bundle: true,
    write: false,
    format: 'iife',
    jsx: 'automatic',
    platform: 'browser',
    alias: { 'node:os': stub, 'node:path': stub },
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
    'id="' + CONTINUE_LIMIT_PAGE.RESULT_ID + '">(.*?)</script>',
    's',
  ).exec(html);
  assert.ok(match?.[1], 'the page finished');
  return JSON.parse(match[1]);
}

void test('clearing the Continue limit removes it, and Ask me keeps it for Continue', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-continue-limit-'));
  t.after(() =>
    rm(root, {
      recursive: true,
      force: true,
      maxRetries: CLEANUP_RETRIES,
      retryDelay: CLEANUP_RETRY_MS,
    }),
  );
  const empty = {
    typing: [],
    value: '',
    placeholder: 'No limit',
    error: '',
  };
  assert.deepEqual(await run(root), {
    clearedAndLeft: { ...empty, saves: [NO_SPENDING_CAP_ATOMIC] },
    leftAgain: { ...empty, saves: [] },
    limitedAgain: { ...empty, saves: ['12000000'], value: '12' },
    clearedAndEntered: { ...empty, saves: [NO_SPENDING_CAP_ATOMIC] },
    tooLow: {
      ...empty,
      saves: [],
      value: '0.5',
      error: 'Enter at least 1 USDC.',
    },
    restored: { ...empty, saves: ['5000000'], value: '5' },
    askedAndBack: { hidden: true, saves: ['5000000'], value: '5' },
    refused: {
      ...empty,
      saves: [NO_SPENDING_CAP_ATOMIC],
      error: CONTINUE_LIMIT_PAGE.FAILURE,
    },
  });
});
