import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { initializeBuyer } from '@gyblos/node/buyer-init';
import { closeMain } from '@gyblos/node-app/buyer-channel-close-cli';
import { main as withdrawMain } from '@gyblos/node-app/buyer-withdraw-paid';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { WITHDRAW_STEPS } from '@gyblos/node/buyer-withdraw';
import type { BatchRecoveryResult } from '@gyblos/payments-upto/batch-session';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';

import { answers, home, role } from './support/buyer-init';
import { makeCode, signerFor } from './support/promo-code';
import { multisellerLoopback } from './support/multiseller-session';

const BIN = new URL('../apps/node/src/bin.ts', import.meta.url).pathname;
const ROOT = new URL('..', import.meta.url).pathname;

function buyer(
  environment: Record<string, string>,
  args: readonly string[],
  extra: Record<string, string> = {},
): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, ['--import', 'tsx', BIN, 'buyer', ...args], {
    cwd: ROOT,
    env: { ...process.env, ...environment, ...extra },
    encoding: 'utf8',
  });
}

async function configured(t: TestContext, open = false) {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(
    open
      ? { ...answers(), sellerNodeId: '', sellerOwner: '', maxUsdc: '0.01' }
      : { ...answers(), maxUsdc: '0.01' },
    { environment: fixture.environment, prepareRole: async () => role() },
  );
  return fixture;
}

function document(output: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(output);
  assert.ok(parsed !== null && typeof parsed === 'object');
  assert.equal((output.match(/"ok":/g) ?? []).length, 1, output);
  assert.equal((parsed as Record<string, unknown>).version, 1);
  return parsed as Record<string, unknown>;
}

const payload = (output: string) =>
  document(output).data as Record<string, unknown>;

const detailOf = (doc: Record<string, unknown>) =>
  doc.detail as Record<string, unknown>;

void test('buyer init human help and refusals are unchanged', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const help = buyer(fixture.environment, ['init', '--help']);
  assert.equal(help.status, 0);
  assert.equal(
    help.stdout,
    'Usage: gyblos buyer init [--advanced] [--network devnet|mainnet]\nDefault: Seller NodeId, owner wallet, then confirm free defaults.\n--advanced: configure the exact model, limits and endpoints.\n--network: the Solana network this buyer home pays on, devnet by default. A home stays on one network.\nInteractive setup. Existing buyer settings are never overwritten.\n',
  );
  assert.equal(help.stderr, '');
  const invalid = buyer(fixture.environment, ['init', '--nope']);
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, '');
  assert.equal(
    invalid.stderr,
    'Usage: gyblos buyer init [--advanced] [--network devnet|mainnet] [--help]\n',
  );
  const terminal = buyer(fixture.environment, ['init']);
  assert.equal(terminal.status, 1);
  assert.equal(terminal.stdout, '');
  assert.equal(
    terminal.stderr,
    'gyblos buyer init needs an interactive terminal. No settings were changed.\n',
  );
});

void test('buyer settings verbs keep their saved lines', async (t) => {
  const fixture = await configured(t, true);
  const saved = (args: readonly string[], line: string) => {
    const result = buyer(fixture.environment, args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, line);
    assert.equal(result.stderr, '');
  };
  saved(['auto', '0.052', '0.208'], 'Auto settings saved. Restart the buyer to apply them.\n');
  saved(['auto', 'off'], 'Auto settings saved. Restart the buyer to apply them.\n');
  saved(['when-exhausted', 'ask'], 'Exhausted-channel behavior saved.\n');
  saved(['when-exhausted', 'continue', '5'], 'Exhausted-channel behavior saved.\n');
  saved(['max-channels', '3'], 'Most channels open at once saved.\n');
  saved(['code', 'off'], 'Promo code removed. Restart the buyer to apply.\n');
  const usage = buyer(fixture.environment, ['when-exhausted']);
  assert.equal(usage.status, 1);
  assert.equal(usage.stdout, '');
  assert.equal(
    usage.stderr,
    'Usage: gyblos buyer when-exhausted continue <total USDC> | ask | stop\n',
  );
  const auto = buyer(fixture.environment, ['auto']);
  assert.equal(auto.status, 1);
  assert.equal(auto.stderr, 'Usage: gyblos buyer auto <max input USDC/Mtok> <max output USDC/Mtok> | off\n');
});

void test('buyer settings verbs keep their missing-init line', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  for (const args of [['auto', 'off'], ['code', 'off']]) {
    const result = buyer(fixture.environment, args);
    assert.equal(result.status, 1, args.join(' '));
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, 'Run `gyblos buyer init` first.\n');
  }
});

void test('buyer agent keeps its usage, printed configuration and written files', async (t) => {
  const fixture = await configured(t);
  const fakeHome = await mkdtemp(join(tmpdir(), 'gyblos-agent-home-'));
  t.after(() => rm(fakeHome, { recursive: true, force: true }));
  const usage = buyer(fixture.environment, ['agent', 'nope']);
  assert.equal(usage.status, 1);
  assert.equal(usage.stdout, '');
  assert.equal(
    usage.stderr,
    'Usage: gyblos buyer agent <opencode|pi|codex|claude> [--write] [--context <tokens>] [--token-env <NAME>]\n',
  );
  const printed = buyer(fixture.environment, ['agent', 'codex'], {
    HOME: fakeHome,
  });
  assert.equal(printed.status, 0, printed.stderr);
  assert.ok(printed.stdout.startsWith('# config.toml\n'));
  assert.ok(printed.stdout.endsWith('Run `codex --profile gyblos`, or `codex --profile gyblos-<model>` for another model.\n'));
  assert.equal(printed.stderr, '');
  const written = buyer(fixture.environment, ['agent', 'codex', '--write'], {
    HOME: fakeHome,
  });
  assert.equal(written.status, 0, written.stderr);
  assert.equal(
    written.stdout,
    `Updated ${fakeHome}/.codex/config.toml.\nWrote ${fakeHome}/.codex/gyblos.config.toml.\nWrote ${fakeHome}/.codex/gyblos-qwen3-0-6b.config.toml.\nRun \`codex --profile gyblos\`, or \`codex --profile gyblos-<model>\` for another model.\n`,
  );
});

void test('buyer withdraw keeps its usage and role lines', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const usage = buyer(fixture.environment, ['withdraw', '--nope']);
  assert.equal(usage.status, 1);
  assert.equal(usage.stdout, '');
  assert.equal(
    usage.stderr,
    'Usage: gyblos buyer withdraw [--yes]\nWithdraws from closed payment channels. On mainnet it asks before it signs; --yes confirms for scripts.\n',
  );
  const noRole = buyer(fixture.environment, ['withdraw']);
  assert.equal(noRole.status, 1);
  assert.equal(noRole.stdout, '');
  assert.equal(
    noRole.stderr,
    'PAID_WITHDRAW_ROLE_INVALID: the buyer role or its wallet key is missing or does not match; in a new home, run `gyblos buyer init` first\n',
  );
});

void test('buyer channels close keeps its usage and no-match lines', async (t) => {
  const fixture = await configured(t);
  const usage = buyer(fixture.environment, ['channels', 'close']);
  assert.equal(usage.status, 1);
  assert.equal(usage.stdout, '');
  assert.equal(
    usage.stderr,
    'Usage: gyblos buyer channels close <seller id prefix> [--yes]\n',
  );
  const noMatch = buyer(fixture.environment, [
    'channels',
    'close',
    'ffff',
  ]);
  assert.equal(noMatch.status, 1);
  assert.equal(noMatch.stdout, '');
  assert.equal(
    noMatch.stderr,
    'No payment channel has a seller id starting with ffff; run `gyblos buyer channels` to list them.\n',
  );
});
