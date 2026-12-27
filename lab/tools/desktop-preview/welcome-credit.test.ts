import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { DESKTOP } from '@gyblos/desktop/window-chrome';

import { buildPreview } from './build';
import { probePreview } from './probe-preview';

let root = '';
let dist = '';
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'gyblos-welcome-credit-'));
  dist = await buildPreview(join(root, 'dist'));
});
after(async () => {
  if (root) await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

for (const welcome of [
  'eligible',
  'expired',
  'full',
  'young',
  'spent',
  'unavailable',
]) {
  void test(
    'welcome credit requires an explicit claim: ' + welcome,
    async () => {
      const source = await readFile(
        new URL('./check-welcome.ts', import.meta.url),
        'utf8',
      );
      const result = await probePreview({
        root,
        dist,
        source,
        invoke: 'checkWelcome()',
        params: { screen: 'payments', network: 'mainnet', welcome },
        width: DESKTOP.MIN_WIDTH,
      });
      assert.equal(result.passed, 'true', result.error);
    },
  );
}

void test('the desktop Billing renderer uses explicit Claim through the login bridge', async () => {
  const desktop = join(dist, 'desktop');
  const entry = join(desktop, 'index.html');
  await copyFile(join(dist, 'preview.js'), join(desktop, 'preview.js'));
  await writeFile(
    entry,
    (await readFile(entry, 'utf8')).replace(
      '<script type="module"',
      '<script src="./preview.js"></script><script type="module"',
    ),
  );
  const source = await readFile(
    new URL('./check-welcome.ts', import.meta.url),
    'utf8',
  );
  const result = await probePreview({
    root,
    dist: desktop,
    source,
    invoke: 'checkWelcome()',
    params: {
      desktop: 'true',
      screen: 'chat',
      'connection-state': 'ready',
      'seller-budget': 'ready',
      network: 'mainnet',
      funding: 'ready',
      welcome: 'eligible',
    },
    width: DESKTOP.MIN_WIDTH,
  });
  const closed = await probePreview({
    root,
    dist: desktop,
    source,
    invoke: 'checkWelcome()',
    params: {
      desktop: 'true',
      closeOffer: 'true',
      screen: 'chat',
      'connection-state': 'ready',
      'seller-budget': 'ready',
      network: 'mainnet',
      funding: 'ready',
      welcome: 'eligible',
    },
    width: DESKTOP.MIN_WIDTH,
  });
  const wallet = await probePreview({
    root,
    dist: desktop,
    source,
    invoke: 'checkWelcome()',
    params: {
      desktop: 'true',
      screen: 'chat',
      'connection-state': 'ready',
      'seller-budget': 'ready',
      network: 'mainnet',
      funding: 'ready',
      welcome: 'spent',
    },
    width: DESKTOP.MIN_WIDTH,
  });
  const unavailable = await probePreview({
    root,
    dist: desktop,
    source,
    invoke: 'checkWelcome()',
    params: {
      desktop: 'true',
      screen: 'chat',
      'connection-state': 'ready',
      'seller-budget': 'ready',
      network: 'mainnet',
      funding: 'ready',
      welcome: 'unavailable',
    },
    width: DESKTOP.MIN_WIDTH,
  });
  assert.equal(unavailable.passed, 'true', unavailable.error);
  assert.equal(wallet.passed, 'true', wallet.error);
  assert.equal(closed.passed, 'true', closed.error);
  assert.equal(result.passed, 'true', result.error);
});
