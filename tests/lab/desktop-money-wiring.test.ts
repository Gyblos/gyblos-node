import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';

import { BALANCE_WATCH } from '@gyblos/desktop/ui-constants';
import { X402_ACTION } from '@gyblos/desktop/x402-model';

import { render } from '../../lab/tools/desktop-preview/preview-render';
import { MONEY_WIRING_PAGE } from '../support/desktop-money-wiring-case';
import { singleChannel } from '../support/desktop-when-exhausted';

const PAGE_WIDTH = 1024;
const page = fileURLToPath(
  new URL('../support/desktop-money-wiring-page.ts', import.meta.url),
);
const desktop = fileURLToPath(new URL('../../apps/desktop/', import.meta.url));

let root = '';
let result: Record<string, unknown> = {};

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'gyblos-money-wiring-'));
  const bundle = await build({
    stdin: {
      contents: [
        "import { createElement } from 'react';",
        "import { createRoot } from 'react-dom/client';",
        'import { startMoneyWiringPage } from ' + JSON.stringify(page) + ';',
        'void startMoneyWiringPage({ createElement, createRoot });',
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
    'id="' + MONEY_WIRING_PAGE.RESULT_ID + '">(.*?)</script>',
    's',
  ).exec(html);
  assert.ok(match?.[1], 'the page finished');
  result = JSON.parse(match[1]);
  assert.equal(result.failure, undefined);
});
after(async () => {
  if (root) await rm(root, { recursive: true, force: true, maxRetries: 10 });
});

void test('each button of a failed answer opens the place it names', () => {
  assert.deepEqual(result.failedTurns, {
    refusedSeller: ['sellers'],
    declined: ['edit'],
    limited: ['settings'],
    unlimited: ['channels'],
  });
});

void test('a paid pick funded only by idle channels waits for the question', () => {
  const { policyId } = singleChannel();
  assert.deepEqual(result.fundedPick, [policyId, false]);
  assert.deepEqual(result.idlePick, [policyId, true]);
});

void test('funds recovery starts only after the wallet is unlocked, and pays from that wallet', () => {
  assert.deepEqual(result.fundsRecovery, {
    lockedDisabled: true,
    started: [
      ['4Ui1dfvqbFx9CtjXNcKajHdr7aKT1nbYRiYjB1s7umNy', MONEY_WIRING_PAGE.PAYER],
    ],
  });
});

void test('Billing adds funds without a balance, finishes an external session and drops an edit when the policy changes', () => {
  assert.deepEqual(result.billing, {
    addFunds: 2,
    actions: [{ action: X402_ACTION.FINISH }],
    editKeptForNewPolicy: false,
  });
});

void test('the open Add funds window makes the balance watch check sooner', () => {
  const delays = result.addFundsPace;
  assert.ok(Array.isArray(delays));
  assert.ok(delays.includes(BALANCE_WATCH.addingFundsMs));
});
