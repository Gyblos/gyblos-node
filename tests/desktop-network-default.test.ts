import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { desktopX402Paths } from '@gyblos/config/home-desktop';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { desktopNetworkStore } from '@gyblos/desktop/network-store';

void test('a new desktop profile opens on mainnet, even with root buyer diagnostics or keys', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'desktop-network-new-'));
  assert.equal(
    await desktopNetworkStore(profile).read(),
    SOLANA_NETWORKS.MAINNET,
  );
  await mkdir(join(profile, 'buyer', 'diagnostics'), { recursive: true });
  await writeFile(join(profile, 'buyer', 'buyer.json'), '[]\n');
  assert.equal(
    await desktopNetworkStore(profile).read(),
    SOLANA_NETWORKS.MAINNET,
  );
});

void test('a profile with a devnet buyer and no saved network stays on devnet', async () => {
  const withRole = await mkdtemp(join(tmpdir(), 'desktop-network-role-'));
  await mkdir(join(withRole, 'buyer'));
  await writeFile(join(withRole, 'buyer', 'config.toml'), 'version = 1\n');
  assert.equal(
    await desktopNetworkStore(withRole).read(),
    SOLANA_NETWORKS.DEVNET,
  );
  const withState = await mkdtemp(join(tmpdir(), 'desktop-network-x402-'));
  await writeFile(desktopX402Paths(withState).state, '{}\n');
  assert.equal(
    await desktopNetworkStore(withState).read(),
    SOLANA_NETWORKS.DEVNET,
  );
});
