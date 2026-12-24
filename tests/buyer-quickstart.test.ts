import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { DEVNET_USDC } from '@gyblos/config';

import { inHome, setupBuyer } from './support/buyer-home';

void test('quickstart shows wallet address and balance', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-quickstart-'));
  try {
    const address = await setupBuyer(home, DEVNET_USDC);
    await inHome(home, async () => {
      const { quickstartCommand } = await import(
        '@gyblos/node-app/buyer-quickstart'
      );
      const lines: string[] = [];
      const original = process.stdout.write;
      process.stdout.write = ((text: string) => {
        lines.push(text);
        return true;
      }) as typeof process.stdout.write;
      try {
        await quickstartCommand(['--dry-run']);
      } finally {
        process.stdout.write = original;
      }
      const output = lines.join('');
      assert.ok(output.includes(address), `expected address in: ${output}`);
      assert.ok(
        output.toLowerCase().includes('balance'),
        `expected balance info in: ${output}`,
      );
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

void test('quickstart fails when no buyer home exists', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-quickstart-empty-'));
  try {
    await inHome(home, async (errors) => {
      const { quickstartCommand } = await import(
        '@gyblos/node-app/buyer-quickstart'
      );
      await quickstartCommand(['--dry-run']);
      assert.ok(errors.length > 0, 'expected an error on stderr');
      assert.notEqual(process.exitCode, 0);
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

void test('quickstart supports --json output', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-quickstart-json-'));
  try {
    const address = await setupBuyer(home, DEVNET_USDC);
    await inHome(home, async () => {
      const { quickstartCommand } = await import(
        '@gyblos/node-app/buyer-quickstart'
      );
      const lines: string[] = [];
      const original = process.stdout.write;
      process.stdout.write = ((text: string) => {
        lines.push(text);
        return true;
      }) as typeof process.stdout.write;
      try {
        await quickstartCommand(['--dry-run', '--json']);
      } finally {
        process.stdout.write = original;
      }
      const output = lines.join('');
      const parsed = JSON.parse(output) as { address?: string };
      assert.equal(parsed.address, address);
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
