import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { DEVNET_USDC } from '@gyblos/config';

import { inHome, setupBuyer } from './support/buyer-home';

const NO_CLIPBOARD = { copy: () => Promise.resolve(false) };

async function captureStdout(run: () => Promise<void>): Promise<string> {
  const lines: string[] = [];
  const original = process.stdout.write;
  process.stdout.write = ((text: string) => {
    lines.push(text);
    return true;
  }) as typeof process.stdout.write;
  try {
    await run();
  } finally {
    process.stdout.write = original;
  }
  return lines.join('');
}

void test('wallet address prints the buyer wallet address and the Solana network', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-wallet-test-'));
  try {
    const address = await setupBuyer(home, DEVNET_USDC);
    await inHome(home, async (errors) => {
      const { walletCommand } =
        await import('@gyblos/node-app/buyer-wallet-cli');
      const copied: string[] = [];
      const output = await captureStdout(() =>
        walletCommand(['address'], {
          copy: (text: string) => {
            copied.push(text);
            return Promise.resolve(false);
          },
        }),
      );
      assert.ok(output.includes(address), `expected ${address} in: ${output}`);
      assert.ok(
        output.includes('Solana devnet'),
        `expected the Solana network in: ${output}`,
      );
      assert.deepEqual(copied, [address]);
      assert.ok(
        !output.includes('copied to clipboard'),
        `a refused copy must not be claimed in: ${output}`,
      );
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
      const { walletCommand } =
        await import('@gyblos/node-app/buyer-wallet-cli');
      await walletCommand(['address'], NO_CLIPBOARD);
      assert.ok(errors.length > 0, 'expected an error on stderr');
      assert.notEqual(process.exitCode, 0);
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

void test('wallet address supports --json output with the shared envelope', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-wallet-json-'));
  try {
    const address = await setupBuyer(home, DEVNET_USDC);
    await inHome(home, async () => {
      const { walletCommand } =
        await import('@gyblos/node-app/buyer-wallet-cli');
      const output = await captureStdout(() =>
        walletCommand(['address', '--json'], NO_CLIPBOARD),
      );
      const parsed = JSON.parse(output) as {
        ok: boolean;
        data?: { address?: string; network?: string };
      };
      assert.equal(parsed.ok, true);
      assert.equal(parsed.data?.address, address);
      assert.equal(parsed.data?.network, 'devnet');
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

void test('wallet json failure uses the shared envelope', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-wallet-json-fail-'));
  try {
    await inHome(home, async () => {
      const { walletCommand } =
        await import('@gyblos/node-app/buyer-wallet-cli');
      const output = await captureStdout(() =>
        walletCommand(['address', '--json'], NO_CLIPBOARD),
      );
      const parsed = JSON.parse(output) as { ok: boolean; code?: string };
      assert.equal(parsed.ok, false);
      assert.equal(parsed.code, 'CLI_CONFIG_MISSING');
      assert.notEqual(process.exitCode, 0);
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

void test('wallet with no subcommand prints usage', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-wallet-usage-'));
  try {
    await inHome(home, async (errors) => {
      const { walletCommand } =
        await import('@gyblos/node-app/buyer-wallet-cli');
      await walletCommand([], NO_CLIPBOARD);
      assert.ok(errors.length > 0, 'expected usage on stderr');
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

void test('wallet rejects extra words after the subcommand', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-wallet-extra-'));
  try {
    await inHome(home, async (errors) => {
      const { walletCommand } =
        await import('@gyblos/node-app/buyer-wallet-cli');
      const output = await captureStdout(() =>
        walletCommand(['address', 'extra'], NO_CLIPBOARD),
      );
      assert.equal(output, '');
      assert.ok(errors.length > 0, 'expected usage on stderr');
      assert.notEqual(process.exitCode, 0);
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
