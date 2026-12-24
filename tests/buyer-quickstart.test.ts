import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { DEVNET_USDC, FILE_MODES } from '@gyblos/config';

import { inHome, setupBuyer } from './support/buyer-home';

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

async function useUnreachableRpc(home: string): Promise<void> {
  const path = join(home, 'buyer', 'role.json');
  const role = JSON.parse(await readFile(path, 'utf8')) as {
    rpcUrl?: string;
  };
  role.rpcUrl = 'http://127.0.0.1:9';
  await writeFile(path, JSON.stringify(role), { mode: FILE_MODES.privateFile });
}

void test('quickstart shows the wallet address, the Solana network and the balance line', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-quickstart-'));
  try {
    const address = await setupBuyer(home, DEVNET_USDC);
    await useUnreachableRpc(home);
    await inHome(home, async () => {
      const { quickstartCommand } =
        await import('@gyblos/node-app/buyer-quickstart');
      const output = await captureStdout(() => quickstartCommand([]));
      assert.ok(output.includes(address), `expected address in: ${output}`);
      assert.ok(
        output.includes('Solana devnet'),
        `expected the Solana network in: ${output}`,
      );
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
      const { quickstartCommand } =
        await import('@gyblos/node-app/buyer-quickstart');
      await quickstartCommand([]);
      assert.ok(errors.length > 0, 'expected an error on stderr');
      assert.notEqual(process.exitCode, 0);
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

void test('quickstart supports --json output with the shared envelope', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-quickstart-json-'));
  try {
    const address = await setupBuyer(home, DEVNET_USDC);
    await useUnreachableRpc(home);
    await inHome(home, async () => {
      const { quickstartCommand } =
        await import('@gyblos/node-app/buyer-quickstart');
      const output = await captureStdout(() => quickstartCommand(['--json']));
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

void test('quickstart json failure uses the shared envelope', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-quickstart-json-fail-'));
  try {
    await inHome(home, async () => {
      const { quickstartCommand } =
        await import('@gyblos/node-app/buyer-quickstart');
      const output = await captureStdout(() => quickstartCommand(['--json']));
      const parsed = JSON.parse(output) as { ok: boolean; code?: string };
      assert.equal(parsed.ok, false);
      assert.equal(parsed.code, 'CLI_CONFIG_MISSING');
      assert.notEqual(process.exitCode, 0);
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

void test('quickstart prints the steps that sign in, create a key and connect the tool', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-quickstart-steps-'));
  try {
    await setupBuyer(home, DEVNET_USDC);
    await useUnreachableRpc(home);
    await inHome(home, async () => {
      const { quickstartCommand } =
        await import('@gyblos/node-app/buyer-quickstart');
      const output = await captureStdout(() => quickstartCommand([]));
      assert.ok(
        output.includes('gyblos buyer login'),
        `expected the sign-in step in: ${output}`,
      );
      assert.ok(
        output.includes('gyblos buyer keys create my-key --limit 5'),
        `expected the key step in: ${output}`,
      );
      assert.ok(
        output.includes('GYBLOS_API_KEY'),
        `expected the key export step in: ${output}`,
      );
      assert.ok(
        output.includes(
          'gyblos buyer agent codex --write --token-env GYBLOS_API_KEY',
        ),
        `expected the connect step in: ${output}`,
      );
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

void test('quickstart rejects the removed flags and extra words', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-quickstart-flags-'));
  try {
    await setupBuyer(home, DEVNET_USDC);
    await inHome(home, async (errors) => {
      const { quickstartCommand } =
        await import('@gyblos/node-app/buyer-quickstart');
      for (const argv of [
        ['--dry-run'],
        ['--free-only'],
        ['--port', '4031'],
        ['extra'],
      ]) {
        process.exitCode = 0;
        errors.length = 0;
        await quickstartCommand(argv);
        assert.notEqual(process.exitCode, 0, `expected failure for ${argv}`);
        assert.ok(errors.length > 0, `expected usage for ${argv}`);
      }
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
