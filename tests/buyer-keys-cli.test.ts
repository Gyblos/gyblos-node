import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { DEVNET_USDC } from '@gyblos/config';

import { inHome, setupBuyer } from './support/buyer-home';

void test('keys list fails when no buyer is running', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-keys-'));
  try {
    await setupBuyer(home, DEVNET_USDC);
    await inHome(home, async (errors) => {
      const { keysCommand } = await import('@gyblos/node-app/buyer-keys-cli');
      await keysCommand(['list']);
      assert.ok(errors.length > 0, 'expected an error on stderr');
      assert.notEqual(process.exitCode, 0);
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

void test('keys with no subcommand prints usage', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-keys-usage-'));
  try {
    await inHome(home, async (errors) => {
      const { keysCommand } = await import('@gyblos/node-app/buyer-keys-cli');
      await keysCommand([]);
      assert.ok(errors.length > 0, 'expected usage on stderr');
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

void test('keys create requires a name', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-keys-create-'));
  try {
    await inHome(home, async (errors) => {
      const { keysCommand } = await import('@gyblos/node-app/buyer-keys-cli');
      await keysCommand(['create']);
      assert.ok(errors.length > 0, 'expected usage on stderr');
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

void test('keys revoke requires an id', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-keys-revoke-'));
  try {
    await inHome(home, async (errors) => {
      const { keysCommand } = await import('@gyblos/node-app/buyer-keys-cli');
      await keysCommand(['revoke']);
      assert.ok(errors.length > 0, 'expected usage on stderr');
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
