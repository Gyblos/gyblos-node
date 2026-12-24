import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { DEVNET_USDC } from '@gyblos/config';

import { inHome, setupBuyer } from './support/buyer-home';

void test('wallet address prints the buyer wallet address', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-wallet-test-'));
  try {
    const address = await setupBuyer(home, DEVNET_USDC);
    await inHome(home, async (errors) => {
      const { walletCommand } = await import(
        '@gyblos/node-app/buyer-wallet-cli'
      );
      const lines: string[] = [];
      const original = process.stdout.write;
      process.stdout.write = ((text: string) => {
        lines.push(text);
        return true;
      }) as typeof process.stdout.write;
      try {
        await walletCommand(['address']);
      } finally {
        process.stdout.write = original;
      }
      const output = lines.join('');
      assert.ok(output.includes(address), `expected ${address} in: ${output}`);
      assert.equal(errors.length, 0, `unexpected stderr: ${errors.join('')}`);
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

void test('wallet address fails when no buyer home exists', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-wallet-empty-'));
  try {
    await inHome(home, async (errors) => {
      const { walletCommand } = await import(
        '@gyblos/node-app/buyer-wallet-cli'
      );
      await walletCommand(['address']);
      assert.ok(errors.length > 0, 'expected an error on stderr');
      assert.notEqual(process.exitCode, 0);
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

void test('wallet address supports --json output', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-wallet-json-'));
  try {
    const address = await setupBuyer(home, DEVNET_USDC);
    await inHome(home, async () => {
      const { walletCommand } = await import(
        '@gyblos/node-app/buyer-wallet-cli'
      );
      const lines: string[] = [];
      const original = process.stdout.write;
      process.stdout.write = ((text: string) => {
        lines.push(text);
        return true;
      }) as typeof process.stdout.write;
      try {
        await walletCommand(['address', '--json']);
      } finally {
        process.stdout.write = original;
      }
      const output = lines.join('');
      const parsed = JSON.parse(output) as { address: string };
      assert.equal(parsed.address, address);
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

void test('wallet with no subcommand prints usage', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-wallet-usage-'));
  try {
    await inHome(home, async (errors) => {
      const { walletCommand } = await import(
        '@gyblos/node-app/buyer-wallet-cli'
      );
      await walletCommand([]);
      assert.ok(errors.length > 0, 'expected usage on stderr');
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
