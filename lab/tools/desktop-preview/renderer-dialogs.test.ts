import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { buildPreview } from './build';
import { PREVIEW_ONBOARDING, PREVIEW_QUERY } from './constants';
import { probePreview } from './probe-preview';

const WIDE = 1200;

let root = '';
let dist = '';
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'gyblos-renderer-dialogs-'));
  const output = await buildPreview(join(root, 'dist'));
  dist = join(output, 'desktop');
  await copyFile(join(output, 'preview.js'), join(dist, 'preview.js'));
  const entry = join(dist, 'index.html');
  await writeFile(
    entry,
    (await readFile(entry, 'utf8')).replace(
      '<script type="module"',
      '<script src="./preview.js"></script><script type="module"',
    ),
  );
});
after(async () => {
  if (root) await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

async function probe(
  file: string,
  invoke: string,
  extra: Record<string, string> = {},
  reduceMotion = true,
) {
  const result = await probePreview({
    root,
    dist,
    source: await readFile(new URL(file, import.meta.url), 'utf8'),
    invoke,
    params: {
      screen: 'chat',
      'connection-state': 'ready',
      funding: 'ready',
      'seller-budget': 'ready',
      ...extra,
    },
    width: WIDE,
    reduceMotion,
  });
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.passed, 'yes');
}
const sellerWindow = (scenario: string) =>
  probe(
    './check-seller-window.ts',
    `checkSellerWindow(window.desktopCatalog, '${scenario}')`,
  );

void test('the sellers window keeps the offer picked by hand when its list is empty for a moment', () =>
  sellerWindow('by-hand'));

void test('the sellers window never comes back with a paid offer in place of the free one', () =>
  sellerWindow('free-left'));

void test('Quick actions opens with the cursor in its search box', () =>
  probe('./check-quick-actions.ts', 'checkQuickActions()'));

const bridges = (invoke: string, extra?: Record<string, string>) =>
  probe('./check-app-bridges.ts', invoke, extra);

void test('the install prompt submits once, stays open while the move runs and reads the prompt again after a refusal', () =>
  bridges('checkInstallPrompt()'));

void test('Not now closes the install prompt and tells the host', () =>
  bridges('checkInstallNotNow()'));

void test('the install prompt also opens during the first-run wallet setup', () =>
  bridges('checkInstallNotNow()', {
    [PREVIEW_ONBOARDING.QUERY]: PREVIEW_ONBOARDING.NEW,
  }));

void test('the window reads the buyer status again when the host reports a new payer', () =>
  bridges('checkPayerNotice()'));

void test('Escape closes the conversation search without stopping the running answer', () =>
  bridges('checkHistorySearch()'));

for (const works of [true, false])
  void test(`copying the wallet address reports ${works ? 'success' : 'a refused clipboard'}`, () =>
    bridges(`checkCopyFeedback(${works})`));

void test('choosing a paid seller prepares its channel', () =>
  bridges("checkPaidPick('c7d2')"));

void test('choosing a paid seller covered only by idle channels prepares nothing before the question', () =>
  bridges("checkPaidPick('c7d2', '2000000')"));

void test('the arrows move between networks without switching, and a pending switch is disabled', () =>
  bridges('checkNetworkSwitch()', {
    [PREVIEW_QUERY.DEVELOPER]: PREVIEW_QUERY.DEVELOPER_ON,
    [PREVIEW_QUERY.NETWORK]: PREVIEW_QUERY.NETWORK_TESTNET,
  }));

for (const reduced of [true, false])
  void test(`changing page and folding the sidebar ${reduced ? 'stays still with' : 'moves without'} reduced motion`, () =>
    probe(
      './check-app-bridges.ts',
      `checkMotion(${reduced})`,
      undefined,
      reduced,
    ));
