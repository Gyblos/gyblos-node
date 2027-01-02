import assert from 'node:assert/strict';
import test from 'node:test';

import { DEVNET, MAINNET } from '@gyblos/config/network';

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
