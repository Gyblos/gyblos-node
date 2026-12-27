import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { DEVNET, MAINNET } from '@gyblos/config/network';

const preview = new URL('../../lab/tools/desktop-preview/', import.meta.url);
const views = new URL('views/', preview);
const view = (name: string) => readFile(new URL(name, views), 'utf8');

async function withPreviewGlobals<T>(
  search: string,
  run: () => Promise<T>,
): Promise<T> {
  const locationBefore = Object.getOwnPropertyDescriptor(
    globalThis,
    'location',
  );
  const windowBefore = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { search },
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {},
  });
  try {
    return await run();
  } finally {
    if (locationBefore)
      Object.defineProperty(globalThis, 'location', locationBefore);
    else Reflect.deleteProperty(globalThis, 'location');
    if (windowBefore) Object.defineProperty(globalThis, 'window', windowBefore);
    else Reflect.deleteProperty(globalThis, 'window');
  }
}

void test('preview funding follows the preview network', async () => {
  const { previewFunding, previewFundingAtomic } =
    await import('../../lab/tools/desktop-preview/funding');
  const checking = previewFundingAtomic('checking');
  assert.equal(checking, 2_000_000);
  const observe = (search: string) =>
    withPreviewGlobals(search, () => previewFunding('payer').balance());
  for (const search of [
    '?funding=ready',
    '?funding=ready&developer=on',
    '?funding=ready&network=testnet',
  ]) {
    const mainnet = await observe(search);
    assert.equal(mainnet?.network, MAINNET);
    assert.equal(mainnet?.faucetAvailable, false);
    assert.equal(mainnet?.balanceAtomic, String(checking));
  }
  const testnet = await observe('?funding=ready&developer=on&network=testnet');
  assert.equal(testnet?.network, DEVNET);
  assert.equal(testnet?.faucetAvailable, true);
  assert.equal(testnet?.balanceAtomic, String(checking));
});

void test('preview recovery rows carry only what the desktop host sends', async () => {
  const [{ previewRecovery }, { recoveryRows }] = await Promise.all([
    import('../../lab/tools/desktop-preview/recovery'),
    import('@gyblos/desktop/recovery-rows'),
  ]);
  for (const search of ['?recovery=gone', '?recovery=halted&sol=low']) {
    const [row] =
      (await withPreviewGlobals(search, () => previewRecovery().list())) ?? [];
    assert.ok(row);
    assert.equal(Object.hasOwn(row, 'model'), false);
    assert.equal(Object.hasOwn(row, 'lastSeenAt'), false);
    const [host] = recoveryRows({
      channels: [
        {
          channelId: row.channelId,
          seller: row.seller,
          sellerNodeId: row.seller,
          depositAtomic: row.depositAtomic,
          spentAtomic: row.spentAtomic,
          open: true,
          graceSeconds: row.graceSeconds ?? 0,
        },
      ],
      listed: new Set(),
      intents: {},
      solLamports: row.solLamports,
    });
    assert.equal(row.feeLamports, host?.feeLamports);
    assert.equal(row.feeLamports, '10000');
  }
});

void test('preview refreshes the observed balance after a simulated top-up and when the picker opens', async () => {
  const { CHAT_FUNDS_REWRITES } =
    await import('../../lab/tools/desktop-preview/funds-build');
  assert.ok(
    CHAT_FUNDS_REWRITES.some(([, to]) =>
      to.includes('refreshFunding={refresh}'),
    ),
  );
  const kit = await view('PreviewKit.tsx.preview');
  assert.match(
    kit,
    /<PreviewFundsDialog[\s\S]*?refreshFunding=\{refreshFunding\}/,
  );
  const dialog = kit.slice(kit.indexOf('export function PreviewFundsDialog'));
  assert.match(dialog, /refreshFunding\?\.\(\)/);
  assert.ok(
    dialog.indexOf('refreshFunding?.()') <
      dialog.indexOf('Preview: simulate 2 USDC arriving'),
  );
  const dropdown = await view('ModelDropdown.tsx.preview');
  assert.match(dropdown, /onOpen=\{refreshFunding\}/);
});

void test('turning developer mode off returns the preview to Mainnet', async () => {
  const settings = await view('Settings.tsx.preview');
  const start = settings.indexOf('function chooseDeveloperMode');
  const choose = settings.slice(start, settings.indexOf('\n}\n', start));
  assert.match(
    choose,
    /params\.set\(PREVIEW_QUERY\.DEVELOPER, PREVIEW_QUERY\.DEVELOPER_ON\)/,
  );
  const off = choose.slice(choose.indexOf('} else {'));
  assert.match(off, /params\.delete\(PREVIEW_QUERY\.DEVELOPER\)/);
  assert.match(off, /params\.delete\(PREVIEW_QUERY\.NETWORK\)/);
});

void test('preview Available is the wallet balance, never reduced by open channels', async () => {
  const kit = await view('PreviewKit.tsx.preview');
  const payments = await view('Payments.tsx.preview');
  const figures = await readFile(
    new URL('../../apps/desktop/src/ui/composer-funding.ts', import.meta.url),
    'utf8',
  );
  assert.match(
    figures,
    /available: wallet === null \? null : usdcDigits\(String\(wallet\)\) \+ stale,/,
  );
  assert.doesNotMatch(figures, /balance\s*-\s*held\b/);
  assert.doesNotMatch(kit, /balance\s*-\s*held\b/);
  assert.match(kit, /const atomic = usePreviewBalance\(\);/);
  assert.doesNotMatch(kit, /usePreviewBalance\(\)\s*-/);
  assert.match(
    payments,
    /value=\{usdcShort\(balance\)\} detail=\{balance > 0n \? 'Ready to use' : PREVIEW_MONEY_COPY\.noBalance\}/,
  );
  assert.doesNotMatch(payments, /balance\s*-\s*locked\b/);
});
