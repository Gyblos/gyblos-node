import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  desktopNetworkPaths,
  desktopX402Paths,
} from '@gyblos/config/home-desktop';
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

void test('a profile whose devnet buyer cannot be checked stays on devnet, not mainnet', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'desktop-network-denied-'));
  const buyer = join(profile, 'buyer');
  await mkdir(buyer);
  await writeFile(join(buyer, 'config.toml'), 'version = 1\n');
  await chmod(buyer, 0o000);
  try {
    assert.equal(
      await desktopNetworkStore(profile).read(),
      SOLANA_NETWORKS.DEVNET,
    );
  } finally {
    await chmod(buyer, 0o700);
  }
});

void test('a saved desktop network file that cannot be read falls back to devnet', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'desktop-network-unreadable-'));
  const state = desktopNetworkPaths(profile).state;
  await writeFile(state, '{"network":"mainnet"}\n');
  await chmod(state, 0o000);
  try {
    assert.equal(
      await desktopNetworkStore(profile).read(),
      SOLANA_NETWORKS.DEVNET,
    );
  } finally {
    await chmod(state, 0o600);
  }
});
