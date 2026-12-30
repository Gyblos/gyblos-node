import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';

import { testPages } from '../../lab/tools/desktop-preview/test-pages';
import { MONEY_PAGE, type MoneyCase } from './desktop-money-case';

const PAGE_WIDTH = 1024;
const CLEANUP_RETRIES = 10;
const CLEANUP_RETRY_MS = 100;
const page = fileURLToPath(new URL('./desktop-money-page.ts', import.meta.url));
const askPage = fileURLToPath(
  new URL('./desktop-ask-page.ts', import.meta.url),
);
const desktop = fileURLToPath(new URL('../../apps/desktop/', import.meta.url));

export function moneyRuns() {
  const render = testPages(PAGE_WIDTH);
  let root = '';
  before(async () => {
    root = await mkdtemp(join(tmpdir(), 'gyblos-money-agreement-'));
    const bundle = await build({
      stdin: {
        contents: [
          "import { createElement, useState } from 'react';",
          "import { createRoot } from 'react-dom/client';",
          'import { startMoneyPage } from ' + JSON.stringify(page) + ';',
          'import { startAskPage } from ' + JSON.stringify(askPage) + ';',
          'const react = { createElement, useState, createRoot };',
          `const asks = location.hash.startsWith('#${MONEY_PAGE.ASK}');`,
          'void (asks ? startAskPage : startMoneyPage)(react);',
        ].join('\n'),
        resolveDir: desktop,
      },
      bundle: true,
      write: false,
      format: 'iife',
      jsx: 'automatic',
      platform: 'browser',
      define: { 'process.env.NODE_ENV': '"production"' },
      plugins: [
        {
          name: 'browser-node',
          setup(plugin) {
            plugin.onResolve({ filter: /^node:/ }, ({ path }) => ({
              path,
              namespace: 'browser-node',
            }));
            plugin.onLoad({ filter: /.*/, namespace: 'browser-node' }, () => ({
              contents: 'module.exports = {}',
            }));
          },
        },
      ],
      logLevel: 'error',
    });
    await writeFile(join(root, 'probe.js'), bundle.outputFiles[0]!.contents);
    await writeFile(
      join(root, 'probe.html'),
      '<!doctype html><meta charset="utf-8"><body><script src="./probe.js"></script></body>',
    );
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

  return async function run(name: MoneyCase) {
    const url = pathToFileURL(join(root, 'probe.html'));
    url.hash = name;
    const html = await render(url);
    const match = new RegExp(
      'id="' + MONEY_PAGE.RESULT_ID + '">(.*?)</script>',
      's',
    ).exec(html);
    assert.ok(match?.[1], 'the page finished');
    const result: unknown = JSON.parse(match[1]);
    assert.ok(result && typeof result === 'object');
    assert.ok('frames' in result && Array.isArray(result.frames));
    assert.ok('chain' in result && Array.isArray(result.chain));
    assert.ok('delays' in result && Array.isArray(result.delays));
    assert.ok('listsAfter' in result && 'reads' in result);
    assert.ok('watched' in result && 'quiet' in result && 'listed' in result);
    return {
      reads: result.reads,
      watched: result.watched,
      quiet: result.quiet,
      listed: result.listed,
      listsAfter: result.listsAfter,
      frames: result.frames.map(String),
      chain: result.chain.map(String),
      delays: result.delays.map(Number),
    };
  };
}
