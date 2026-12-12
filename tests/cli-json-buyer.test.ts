import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { DEVNET_USDC } from '@gyblos/config';
import type { SolanaNetwork } from '@gyblos/config/network';
import { closeMain } from '@gyblos/node-app/buyer-channel-close-cli';
import { buyerInitCommand } from '@gyblos/node-app/buyer-init';
import { main as withdrawMain } from '@gyblos/node-app/buyer-withdraw-paid';
import {
  buildBuyerInit,
  buyerInitDefaults,
  initializeBuyer,
  type BuyerInitAnswers,
} from '@gyblos/node/buyer-init';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { WITHDRAW_STEPS } from '@gyblos/node/buyer-withdraw';
import type { BatchRecoveryResult } from '@gyblos/payments-upto/batch-session';
import {
  PaymentSessionError,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';

import { inHome, setupBuyer } from './support/buyer-home';
import { answers, home, role } from './support/buyer-init';
import { multisellerLoopback } from './support/multiseller-session';

const BIN = new URL('../apps/node/src/bin.ts', import.meta.url).pathname;
const ROOT = new URL('..', import.meta.url).pathname;

function buyer(
  environment: Record<string, string>,
  args: readonly string[],
  extra: Record<string, string> = {},
): SpawnSyncReturns<string> {
  return spawnSync(
    process.execPath,
    ['--import', 'tsx', BIN, 'buyer', ...args],
    {
      cwd: ROOT,
      env: { ...process.env, ...environment, ...extra },
      encoding: 'utf8',
    },
  );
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
    'Usage: gyblos buyer init [--advanced] [--network devnet|mainnet] [--json]\nDefault: Seller NodeId, owner wallet, then confirm free defaults.\n--advanced: configure the exact model, limits and endpoints.\n--network: the Solana network this buyer home pays on, devnet by default. A home stays on one network.\n--json: save the default answers and write one result document; nothing is asked.\nInteractive setup. Existing buyer settings are never overwritten.\n',
  );
  assert.equal(help.stderr, '');
  const invalid = buyer(fixture.environment, ['init', '--nope']);
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, '');
  assert.equal(
    invalid.stderr,
    'Usage: gyblos buyer init [--advanced] [--network devnet|mainnet] [--json] [--help]\n',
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
  saved(
    ['auto', '0.052', '0.208'],
    'Auto settings saved. Restart the buyer to apply them.\n',
  );
  saved(
    ['auto', 'off'],
    'Auto settings saved. Restart the buyer to apply them.\n',
  );
  saved(['when-exhausted', 'ask'], 'Exhausted-channel behavior saved.\n');
  saved(
    ['when-exhausted', 'continue', '5'],
    'Exhausted-channel behavior saved.\n',
  );
  saved(['max-channels', '3'], 'Most channels open at once saved.\n');
  saved(['code', 'off'], 'Promo code removed. Restart the buyer to apply.\n');
  const usage = buyer(fixture.environment, ['when-exhausted']);
  assert.equal(usage.status, 1);
  assert.equal(usage.stdout, '');
  assert.equal(
    usage.stderr,
    'Usage: gyblos buyer when-exhausted continue <total USDC> | ask | stop [--json]\n',
  );
  const auto = buyer(fixture.environment, ['auto']);
  assert.equal(auto.status, 1);
  assert.equal(
    auto.stderr,
    'Usage: gyblos buyer auto <max input USDC/Mtok> <max output USDC/Mtok> | off [--json]\n',
  );
});

void test('buyer settings verbs keep their missing-init line', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  for (const args of [
    ['auto', 'off'],
    ['code', 'off'],
  ]) {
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
    'Usage: gyblos buyer agent <opencode|pi|codex|claude> [--write] [--context <tokens>] [--token-env <NAME>] [--json]\n',
  );
  const printed = buyer(fixture.environment, ['agent', 'codex'], {
    HOME: fakeHome,
  });
  assert.equal(printed.status, 0, printed.stderr);
  assert.ok(printed.stdout.startsWith('# config.toml\n'));
  assert.ok(
    printed.stdout.endsWith(
      'Run `codex --profile gyblos`, or `codex --profile gyblos-<model>` for another model.\n',
    ),
  );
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
    'Usage: gyblos buyer withdraw [--yes] [--json]\nWithdraws from closed payment channels. On mainnet it asks before it signs; --yes confirms for scripts.\n',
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
    'Usage: gyblos buyer channels close <seller id prefix> [--yes] [--json]\n',
  );
  const noMatch = buyer(fixture.environment, ['channels', 'close', 'ffff']);
  assert.equal(noMatch.status, 1);
  assert.equal(noMatch.stdout, '');
  assert.equal(
    noMatch.stderr,
    'No payment channel has a seller id starting with ffff; run `gyblos buyer channels` to list them.\n',
  );
});

void test('buyer init --json answers --help and usage with one document', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const help = buyer(fixture.environment, ['init', '--json', '--help']);
  assert.equal(help.status, 0, help.stdout);
  assert.equal(help.stderr, '');
  const helpDoc = document(help.stdout);
  assert.equal(helpDoc.ok, true);
  assert.match(
    String(payload(help.stdout).usage),
    /^Usage: gyblos buyer init /,
  );
  const invalid = buyer(fixture.environment, [
    'init',
    '--json',
    '--network',
    'nope',
  ]);
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stderr, '');
  const invalidDoc = document(invalid.stdout);
  assert.equal(invalidDoc.ok, false);
  assert.equal(invalidDoc.code, 'CLI_USAGE');
  assert.equal(detailOf(invalidDoc).code, 'BUYER_INIT_INVALID');
  assert.ok(String(invalidDoc.remediation).length > 0);
});

void test('buyer init --json refuses an existing home without prompting or touching the network', async (t) => {
  const fixture = await configured(t);
  const result = buyer(fixture.environment, ['init', '--json']);
  assert.equal(result.status, 1);
  assert.equal(result.stderr, '');
  const doc = document(result.stdout);
  assert.equal(doc.ok, false);
  assert.equal(doc.code, 'CLI_CONFIG_INVALID');
  assert.equal(detailOf(doc).code, 'BUYER_INIT_EXISTS');
  assert.equal(result.stdout.includes(fixture.directory), true);
});

void test('buyer init --json initializes the defaults and reports the plan once', async () => {
  const outputs: string[] = [];
  const received: BuyerInitAnswers[] = [];
  const code = await buyerInitCommand(
    'devnet' as SolanaNetwork,
    {
      preflight: async () => ({
        path: '/synthetic/buyer/config.toml',
        exists: false,
      }),
      initialize: async (input) => {
        received.push(input);
      },
    },
    { stdout: (text) => outputs.push(text) },
  );
  assert.equal(code, 0);
  assert.equal(received.length, 1);
  assert.deepEqual(received[0], buyerInitDefaults('devnet' as SolanaNetwork));
  const output = outputs.join('');
  const data = payload(output);
  assert.equal(data.path, '/synthetic/buyer/config.toml');
  assert.equal(data.network, 'devnet');
  assert.equal(
    data.model,
    buildBuyerInit(received[0]!, 'devnet' as SolanaNetwork).request.selection
      .modelId,
  );
  assert.ok(Array.isArray(data.sellers));
});

void test('buyer settings verbs answer --json with one document and the same exit code', async (t) => {
  const fixture = await configured(t, true);
  const runJson = (args: readonly string[]) => {
    const result = buyer(fixture.environment, [...args, '--json']);
    assert.equal(result.stderr, '', args.join(' '));
    return { status: result.status, doc: document(result.stdout) };
  };
  const auto = runJson(['auto', '0.052', '0.208']);
  assert.equal(auto.status, 0);
  assert.equal(auto.doc.ok, true);
  const prices = auto.doc.data as Record<string, unknown>;
  assert.deepEqual(prices.prices, {
    inputAtomicPerMtok: '52000',
    outputAtomicPerMtok: '208000',
  });
  const exhausted = runJson(['when-exhausted', 'continue', '5']);
  assert.equal(exhausted.status, 0);
  assert.deepEqual(
    (exhausted.doc.data as Record<string, unknown>).whenExhausted,
    { mode: 'continue', budgetAtomic: '5000000' },
  );
  const maxChannels = runJson(['max-channels', '3']);
  assert.equal(maxChannels.status, 0);
  assert.equal(
    (maxChannels.doc.data as Record<string, unknown>).maxChannels,
    3,
  );
  const removed = runJson(['code', 'off']);
  assert.equal(removed.status, 0);
  assert.equal(
    (removed.doc.data as Record<string, unknown>).promoCodeSet,
    false,
  );
  const usage = runJson(['when-exhausted']);
  assert.equal(usage.status, 1);
  assert.equal(usage.doc.ok, false);
  assert.equal(usage.doc.code, 'CLI_USAGE');
  assert.equal(detailOf(usage.doc).code, 'BUYER_SETTINGS_USAGE');
});

void test('a settings verb without --json before -- stays a human run', async (t) => {
  const fixture = await configured(t, true);
  const result = buyer(fixture.environment, [
    'auto',
    '0.052',
    '0.208',
    '--',
    '--json',
  ]);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(
    result.stderr,
    'Usage: gyblos buyer auto <max input USDC/Mtok> <max output USDC/Mtok> | off [--json]\n',
  );
});

void test('a settings verb without init answers --json with a config-missing failure', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const result = buyer(fixture.environment, ['code', 'off', '--json']);
  assert.equal(result.status, 1);
  assert.equal(result.stderr, '');
  const doc = document(result.stdout);
  assert.equal(doc.ok, false);
  assert.equal(doc.code, 'CLI_CONFIG_MISSING');
  assert.equal(detailOf(doc).code, 'PROMO_CODE_MISSING');
});

void test('buyer agent answers --json with the endpoint and writes only its document', async (t) => {
  const fixture = await configured(t);
  const fakeHome = await mkdtemp(join(tmpdir(), 'gyblos-agent-json-'));
  t.after(() => rm(fakeHome, { recursive: true, force: true }));
  const printed = buyer(fixture.environment, ['agent', 'codex', '--json'], {
    HOME: fakeHome,
  });
  assert.equal(printed.status, 0, printed.stderr);
  assert.equal(printed.stderr, '');
  const data = payload(printed.stdout);
  assert.equal(data.tool, 'codex');
  assert.equal(data.written, false);
  assert.deepEqual(data.files, []);
  assert.ok(Array.isArray(data.models) && data.models.length > 0);
  assert.equal(printed.stdout.includes('Run `codex --profile'), false);
  const written = buyer(
    fixture.environment,
    ['agent', 'codex', '--write', '--json'],
    { HOME: fakeHome },
  );
  assert.equal(written.status, 0, written.stderr);
  assert.deepEqual(payload(written.stdout).files, [
    `${fakeHome}/.codex/config.toml`,
    `${fakeHome}/.codex/gyblos.config.toml`,
    `${fakeHome}/.codex/gyblos-qwen3-0-6b.config.toml`,
  ]);
  const usage = buyer(fixture.environment, ['agent', 'nope', '--json']);
  assert.equal(usage.status, 1);
  assert.equal(usage.stderr, '');
  const usageDoc = document(usage.stdout);
  assert.equal(usageDoc.code, 'CLI_USAGE');
  assert.equal(detailOf(usageDoc).code, 'AGENT_SETUP_USAGE');
  const fresh = await home();
  t.after(() => rm(fresh.directory, { recursive: true, force: true }));
  const missing = buyer(fresh.environment, ['agent', 'codex', '--json']);
  assert.equal(missing.status, 1);
  const missingDoc = document(missing.stdout);
  assert.equal(missingDoc.code, 'CLI_CONFIG_MISSING');
  assert.equal(detailOf(missingDoc).code, 'ENDPOINT');
});

void test('buyer withdraw answers --json with one document and keeps exit code 2', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-withdraw-json-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await setupBuyer(directory, DEVNET_USDC);
  const pending: BatchRecoveryResult = {
    channelId: 'ab'.repeat(32),
    step: WITHDRAW_STEPS.CLOSE_REQUESTED,
    transaction: 'synthetic-signature',
    confirmed: true,
    retryAfterSeconds: 900,
    settlement: null,
    failure: null,
    failurePhase: null,
  };
  const output: string[] = [];
  await inHome(directory, async (errors) => {
    const printed: string[] = [];
    await withdrawMain(
      async () => [pending],
      (line) => printed.push(line),
      {
        yes: true,
        json: true,
        output: (text) => output.push(text),
      },
    );
    assert.deepEqual(printed, []);
    assert.deepEqual(errors, []);
    assert.equal(process.exitCode, 2);
  });
  const doc = document(output.join(''));
  assert.equal(doc.ok, true);
  const data = payload(output.join(''));
  assert.deepEqual(data.retryAfterSeconds, 900);
  assert.deepEqual(data.summary, {
    claimable: 0,
    'close-requested': 1,
    waiting: 0,
    distributed: 0,
    nothing: 0,
    refused: 0,
    failed: 0,
  });
});

void test('buyer withdraw --json reports usage and a missing role without human text', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const usage = buyer(fixture.environment, ['withdraw', '--nope', '--json']);
  assert.equal(usage.status, 1);
  assert.equal(usage.stderr, '');
  const usageDoc = document(usage.stdout);
  assert.equal(usageDoc.code, 'CLI_USAGE');
  assert.equal(detailOf(usageDoc).code, 'PAID_WITHDRAW_USAGE');
  const noRole = buyer(fixture.environment, ['withdraw', '--json']);
  assert.equal(noRole.status, 1);
  assert.equal(noRole.stderr, '');
  const roleDoc = document(noRole.stdout);
  assert.equal(roleDoc.code, 'CLI_CONFIG_MISSING');
  assert.equal(detailOf(roleDoc).code, 'PAID_WITHDRAW_ROLE_INVALID');
});

void test('buyer channels close --json settles a channel with one document', async (t) => {
  const f = await openedChannels(t);
  const out: string[] = [];
  const err: string[] = [];
  const code = await closeMain(['3434', '--json'], {
    environment: { GYBLOS_HOME: join(f.a.root, 'multi') },
    now: f.a.now,
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    start: async () => {
      const pool = createBuyerSessionPool(f.options);
      return {
        closeChannel: pool.closeChannel,
        close: async () => {
          await pool.close();
        },
      };
    },
  });
  assert.equal(code, undefined);
  assert.deepEqual(err, []);
  const doc = document(out.join(''));
  assert.equal(doc.ok, true);
  const data = payload(out.join(''));
  assert.equal(data.seller, '34343434');
  assert.equal(data.outcome, 'settled');
  assert.ok(data.settlement);
});

void test('buyer channels close --json reports its refusals without human text', async (t) => {
  const fixture = await configured(t);
  const noMatch = buyer(fixture.environment, [
    'channels',
    'close',
    'ffff',
    '--json',
  ]);
  assert.equal(noMatch.status, 1);
  assert.equal(noMatch.stderr, '');
  const doc = document(noMatch.stdout);
  assert.equal(doc.ok, false);
  assert.equal(doc.code, 'CLI_USAGE');
  assert.equal(detailOf(doc).code, 'CHANNEL_CLOSE_NO_MATCH');
  const usage = buyer(fixture.environment, ['channels', 'close', '--json']);
  assert.equal(usage.status, 1);
  assert.equal(usage.stderr, '');
  const usageDoc = document(usage.stdout);
  assert.equal(usageDoc.code, 'CLI_USAGE');
  assert.equal(detailOf(usageDoc).code, 'CHANNEL_CLOSE_USAGE');
});

void test('a channel whose payment is uncertain is refused as one failure document', async (t) => {
  const f = await openedChannels(t);
  const out: string[] = [];
  const err: string[] = [];
  const code = await closeMain(['3434', '--json'], {
    environment: { GYBLOS_HOME: join(f.a.root, 'multi') },
    now: f.a.now,
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    start: async () => ({
      closeChannel: async () => {
        throw new PaymentSessionError(SESSION_CODES.UNVERIFIED);
      },
      close: async () => {},
    }),
  });
  assert.equal(code, 1);
  assert.deepEqual(err, []);
  const doc = document(out.join(''));
  assert.equal(doc.ok, false);
  assert.equal(doc.code, 'CLI_REMOTE_FAILED');
  assert.equal(detailOf(doc).code, 'CHANNEL_CLOSE_UNCERTAIN');
});

async function openedChannels(t: TestContext) {
  const f = await multisellerLoopback(undefined, undefined, undefined, {
    buyerNodeId: '12'.repeat(32),
    sellers: ['34'.repeat(32), '56'.repeat(32)],
  });
  t.after(f.close);
  const signal = new AbortController().signal;
  const pool = createBuyerSessionPool(f.options);
  await pool.execute(await f.offers[0]!.quote(1), f.offers[0]!.input, signal);
  await pool.close();
  return f;
}
