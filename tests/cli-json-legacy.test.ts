import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';

import { homeLayout, ROLE_FILES, rolePathIn } from '@gyblos/config/home';
import { main as channelsMain } from '@gyblos/node-app/buyer-channels-cli';
import { main as chatMain, chatSession } from '@gyblos/node-app/buyer-chat-cli';
import { main as sellersMain } from '@gyblos/node-app/buyer-sellers-cli';
import { runCli } from '@gyblos/node-app/cli';
import { SELLER_PROMO_COMMANDS } from '@gyblos/node-app/constants';
import {
  DIAGNOSTIC_CAUSES,
  DIAGNOSTIC_FORMAT,
  DIAGNOSTIC_LEVELS,
  DIAGNOSTIC_OUTCOMES,
} from '@gyblos/runtime/constants';
import { createDiagnosticLog } from '@gyblos/runtime/diagnostics';

import { promoCommand } from '../apps/node/src/cli-promo';
import { writeBuyerConfig } from './support/buyer-config';
import { discoveryHome, discoveryRun } from './support/buyer-discovery';
import { sellerHome } from './support/seller-promo-home';

const noRequest: typeof fetch = async () => assert.fail('no request expected');

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    deps: {
      out: (text: string) => out.push(text),
      err: (text: string) => err.push(text),
    },
  };
}

async function sellersHome() {
  const home = await discoveryHome();
  const run = await discoveryRun();
  const { discovery: _discovery, ...config } = run.config;
  await writeBuyerConfig(
    join(homeLayout(home.environment).roles.buyer, 'config.toml'),
    config,
  );
  return { home, run };
}

void test('characterization: buyer sellers text listing is unchanged', async (t) => {
  const { home, run } = await sellersHome();
  t.after(async () => {
    await run.wire.close();
    await home.close();
  });
  const text = capture();
  const code = await sellersMain([], {
    environment: home.environment,
    out: text.deps.out,
    err: text.deps.err,
  });
  assert.equal(code, undefined);
  assert.deepEqual(text.err, []);
  assert.equal(
    text.out.join(''),
    `nodeId    owner     state  source  pinned  model  in/Mtok  out/Mtok  price
${run.known.catalog.nodeId.slice(0, 8)}  ${run.known.catalog.owner.slice(0, 8)}  configured  config  -  -  -  -  -
`,
  );
});

void test('characterization: buyer channels text listing is unchanged', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyb-legacy-channels-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const text = capture();
  const code = await channelsMain([], {
    ...text.deps,
    environment: { GYBLOS_HOME: home },
    now: () => 0,
  });
  assert.equal(code, undefined);
  assert.equal(text.out.join(''), 'No payment channels.\n');
  assert.deepEqual(text.err, []);
});

void test('characterization: buyer chat text turn is unchanged', async () => {
  const output: string[] = [];
  const exit = await chatSession({
    model: 'synthetic',
    maxTokens: 8,
    maxAtomic: '0',
    request: noRequest,
    read: (() => {
      const answers = ['hello', '/exit'];
      return async () => answers.shift();
    })(),
    write: (text) => output.push(text),
    turn: async () => ({
      status: 'complete' as const,
      text: 'answer',
      usage: { input: 3, output: 4 },
    }),
  });
  assert.equal(exit, undefined);
  assert.equal(
    output.join(''),
    'Model: synthetic\nMode: free\nType /new for a new conversation; /exit to quit. History stays in memory only.\n\nTokens: 3 input, 4 output\n',
  );
});

void test('characterization: logs text record is unchanged', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gyb-legacy-logs-'));
  const environment = { GYBLOS_HOME: root };
  t.after(() => rm(root, { recursive: true, force: true }));
  const log = createDiagnosticLog(
    rolePathIn(environment, 'buyer', ROLE_FILES.diagnostics),
  );
  log.write({
    schema: DIAGNOSTIC_FORMAT.schema,
    id: '11111111-1111-4111-8111-111111111111',
    at: '1970-01-01T00:00:01.000Z',
    version: DIAGNOSTIC_FORMAT.sourceVersion,
    level: DIAGNOSTIC_LEVELS.ERROR,
    component: 'synthetic',
    operation: 'request',
    phase: 'execute',
    correlationId: '22222222-2222-4222-8222-222222222222',
    code: 'FAILED',
    outcome: DIAGNOSTIC_OUTCOMES.FAILURE,
    cause: DIAGNOSTIC_CAUSES.UNKNOWN,
    durationMs: 7,
  });
  await log.close();
  let stdout = '';
  const stderr: string[] = [];
  const code = await runCli(['logs', '--role', 'buyer', '--limit', '10'], {
    env: environment,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => stderr.push(text),
  });
  assert.equal(code, 0);
  assert.deepEqual(stderr, []);
  assert.equal(
    stdout,
    '1970-01-01T00:00:01.000Z error synthetic/request execute FAILED failure cause=unknown durationMs=7 correlation=22222222-2222-4222-8222-222222222222 version=source\n',
  );
});

void test('characterization: seller promo list text rows are unchanged', async (t) => {
  const fixture = await sellerHome();
  t.after(() => rm(fixture.root, { recursive: true, force: true }));
  const empty = capture();
  assert.equal(
    await promoCommand([SELLER_PROMO_COMMANDS.LIST], {
      env: fixture.environment,
      stdout: empty.deps.out,
      stderr: empty.deps.err,
    }),
    0,
  );
  assert.equal(empty.out.join(''), 'No promo codes minted.\n');
  await writeFile(
    rolePathIn(fixture.environment, 'seller', ROLE_FILES.sellerPromoBatches),
    `${JSON.stringify({
      version: 1,
      batches: [
        {
          id: '0011223344556677',
          owner: fixture.owner,
          createdAt: 1000,
          expiresAt: 86_401_000,
          discountBps: 5000,
          nonces: ['aa'.repeat(16), 'bb'.repeat(16)],
        },
      ],
    })}\n`,
    { mode: 0o600 },
  );
  const listed = capture();
  assert.equal(
    await promoCommand([SELLER_PROMO_COMMANDS.LIST], {
      env: fixture.environment,
      stdout: listed.deps.out,
      stderr: listed.deps.err,
    }),
    0,
  );
  assert.equal(
    listed.out.join(''),
    '0011223344556677  50% off  minted 1970-01-01T00:00:01.000Z  expires 1970-01-02T00:00:01.000Z  0/2 redeemed\n',
  );
});

function documentOf(output: string) {
  const parsed: unknown = JSON.parse(output);
  assert.ok(parsed !== null && typeof parsed === 'object');
  assert.ok(!Array.isArray(parsed));
  const document = parsed as Record<string, unknown>;
  assert.equal(document.version, 1, output);
  return document;
}

const payloadOf = (output: string) =>
  documentOf(output).data as Record<string, unknown>;

const detailOf = (output: string) =>
  documentOf(output).detail as Record<string, unknown>;

async function sellersWithDiscovery() {
  const home = await discoveryHome();
  const run = await discoveryRun();
  await writeBuyerConfig(
    join(homeLayout(home.environment).roles.buyer, 'config.toml'),
    run.config,
  );
  return { home, run };
}

void test('buyer sellers --json writes one success document with the listing', async (t) => {
  const { home, run } = await sellersWithDiscovery();
  t.after(async () => {
    await run.wire.close();
    await home.close();
  });
  const text = capture();
  const code = await sellersMain(
    ['--json', '--model', run.config.request.selection.modelId],
    {
      environment: home.environment,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ sellers: [run.entry], next: null, generatedAt: 0 }),
          { status: 200 },
        ),
      now: run.context.now,
      out: text.deps.out,
      err: text.deps.err,
    },
  );
  assert.equal(code, 0);
  assert.deepEqual(text.err, []);
  const document = documentOf(text.out.join(''));
  assert.equal(document.ok, true);
  const data = payloadOf(text.out.join(''));
  assert.equal(data.model, run.config.request.selection.modelId);
  assert.equal(data.degraded, false);
  const sellers = data.sellers as { nodeId: string; source: string }[];
  assert.equal(
    sellers.find((seller) => seller.source === 'index')?.nodeId,
    run.known.catalog.nodeId,
  );
});

void test('buyer sellers --json reports a degraded index read inside the document and keeps exit 0', async (t) => {
  const { home, run } = await sellersWithDiscovery();
  t.after(async () => {
    await run.wire.close();
    await home.close();
  });
  const text = capture();
  const code = await sellersMain(['--json'], {
    environment: home.environment,
    fetchImpl: async () => {
      throw new Error('index down');
    },
    now: run.context.now,
    out: text.deps.out,
    err: text.deps.err,
  });
  assert.equal(code, 0);
  const document = documentOf(text.out.join(''));
  assert.equal(document.ok, true);
  const data = payloadOf(text.out.join(''));
  assert.equal(data.degraded, true);
  const sellers = data.sellers as { source: string }[];
  assert.deepEqual(
    sellers.map((seller) => seller.source),
    ['config'],
  );
});

void test('buyer sellers --json without a buyer config writes a failure document', async (t) => {
  const home = await discoveryHome();
  t.after(() => home.close());
  const text = capture();
  const code = await sellersMain(['--json'], {
    environment: home.environment,
    out: text.deps.out,
    err: text.deps.err,
  });
  assert.equal(code, 1);
  assert.deepEqual(text.err, []);
  const document = documentOf(text.out.join(''));
  assert.equal(document.ok, false);
  assert.equal(document.code, 'CLI_CONFIG_MISSING');
  assert.deepEqual(detailOf(text.out.join('')), {
    code: 'BUYER_SELLERS_CONFIG_MISSING',
  });
});

void test('buyer sellers --json with an unknown flag writes a usage document', async (t) => {
  const { home, run } = await sellersWithDiscovery();
  t.after(async () => {
    await run.wire.close();
    await home.close();
  });
  const text = capture();
  const code = await sellersMain(['--json', '--bogus'], {
    environment: home.environment,
    out: text.deps.out,
    err: text.deps.err,
  });
  assert.equal(code, 1);
  assert.deepEqual(text.err, []);
  assert.equal(documentOf(text.out.join('')).code, 'CLI_USAGE');
  assert.equal(detailOf(text.out.join('')).code, 'BUYER_SELLERS_USAGE');
});

void test('buyer channels --json writes the listing inside one success document', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyb-legacy-channels-json-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const text = capture();
  const code = await channelsMain(['--json'], {
    ...text.deps,
    environment: { GYBLOS_HOME: home },
    now: () => 0,
  });
  assert.equal(code, 0);
  assert.deepEqual(text.err, []);
  assert.deepEqual(payloadOf(text.out.join('')), { channels: [] });
});

void test('buyer channels --json with unreadable channels writes a failure document', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gyb-legacy-channels-bad-'));
  const file = join(root, 'not-a-home');
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(file, '');
  const text = capture();
  const code = await channelsMain(['--json'], {
    ...text.deps,
    environment: { GYBLOS_HOME: file },
    now: () => 0,
  });
  assert.equal(code, 1);
  assert.deepEqual(text.err, []);
  const document = documentOf(text.out.join(''));
  assert.equal(document.ok, false);
  assert.equal(document.code, 'CLI_PRIVATE_FILE_UNREADABLE');
  assert.equal(detailOf(text.out.join('')).code, 'CHANNEL_LIST_UNREADABLE');
});

void test('buyer chat --json writes one success document for a completed turn', async () => {
  const output: string[] = [];
  await chatSession({
    model: 'synthetic',
    maxTokens: 8,
    maxAtomic: '0',
    request: noRequest,
    read: (() => {
      const answers = ['hello', '/exit'];
      return async () => answers.shift();
    })(),
    write: (text) => output.push(text),
    json: true,
    turn: async () => ({
      status: 'complete' as const,
      text: 'answer',
      usage: { input: 3, output: 4 },
    }),
  });
  const document = documentOf(
    output
      .join('')
      .split('\n')
      .find((line) => line.startsWith('{')) ?? '',
  );
  assert.equal(document.ok, true);
  assert.deepEqual(document.data, {
    text: 'answer',
    usage: { input: 3, output: 4 },
    payment: null,
  });
});

void test('buyer chat --json writes a failure document with the shortfall in detail', async () => {
  const output: string[] = [];
  const exit = await chatSession({
    model: 'synthetic',
    maxTokens: 8,
    maxAtomic: '1000000',
    network: 'devnet',
    request: noRequest,
    read: async () => 'hello',
    write: (text) => output.push(text),
    json: true,
    turn: async () => ({
      status: 'uncertain' as const,
      code: 'INSUFFICIENT_WALLET_BALANCE',
      neverSent: true,
      wallet: {
        required_atomic: '1000000',
        balance_atomic: '200000',
        network: 'solana:devnet',
        mint: 'mint',
        deposit_address: 'BuyerAddress111111111111111111111111111',
      },
    }),
  });
  assert.equal(exit?.exitCode, 3);
  const document = documentOf(
    output
      .join('')
      .split('\n')
      .find((line) => line.startsWith('{')) ?? '',
  );
  assert.equal(document.ok, false);
  assert.equal(document.code, 'CLI_REMOTE_FAILED');
  assert.deepEqual(document.detail, {
    code: 'INSUFFICIENT_WALLET_BALANCE',
    gyblos_never_sent: true,
    required_atomic: '1000000',
    balance_atomic: '200000',
    network: 'solana:devnet',
    mint: 'mint',
    deposit_address: 'BuyerAddress111111111111111111111111111',
  });
});

void test('buyer chat --json writes a startup failure document', async (t) => {
  const previous = process.exitCode;
  const errors: string[] = [];
  const originalError = console.error;
  console.error = (text: unknown) => errors.push(String(text));
  t.after(() => {
    console.error = originalError;
    process.exitCode = previous;
  });
  const output: string[] = [];
  const input = Readable.from([]);
  await chatMain(
    {
      start: async () => {
        throw new Error('synthetic');
      },
      input,
      output: new Writable({
        write(chunk, _encoding, callback) {
          output.push(String(chunk));
          callback();
        },
      }),
    },
    ['--json'],
  );
  assert.equal(process.exitCode, 1);
  assert.deepEqual(errors, []);
  const document = documentOf(output.join(''));
  assert.equal(document.ok, false);
  assert.equal(document.code, 'CLI_CONFIG_INVALID');
  assert.equal(
    detailOf(output.join('')).code,
    'FREE_BUYER_CONFIGURATION_REQUIRED',
  );
});

void test('logs --json writes one success document per record, one line each', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gyb-legacy-logs-json-'));
  const environment = { GYBLOS_HOME: root };
  t.after(() => rm(root, { recursive: true, force: true }));
  const log = createDiagnosticLog(
    rolePathIn(environment, 'buyer', ROLE_FILES.diagnostics),
  );
  for (const [id, correlationId] of [
    [
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
    ],
    [
      '33333333-3333-4333-8333-333333333333',
      '44444444-4444-4444-8444-444444444444',
    ],
  ] as const)
    log.write({
      schema: DIAGNOSTIC_FORMAT.schema,
      id,
      at: '1970-01-01T00:00:01.000Z',
      version: DIAGNOSTIC_FORMAT.sourceVersion,
      level: DIAGNOSTIC_LEVELS.ERROR,
      component: 'synthetic',
      operation: 'request',
      phase: 'execute',
      correlationId,
      code: 'FAILED',
      outcome: DIAGNOSTIC_OUTCOMES.FAILURE,
      cause: DIAGNOSTIC_CAUSES.UNKNOWN,
      durationMs: 7,
    });
  await log.close();
  let stdout = '';
  const stderr: string[] = [];
  const code = await runCli(['logs', '--role', 'buyer', '--json'], {
    env: environment,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => stderr.push(text),
  });
  assert.equal(code, 0);
  assert.deepEqual(stderr, []);
  const lines = stdout.trimEnd().split('\n');
  assert.equal(lines.length, 2);
  for (const line of lines) {
    const document = documentOf(line);
    assert.equal(document.ok, true);
    const data = document.data as Record<string, unknown>;
    assert.equal(data.phase, 'execute');
    assert.equal(data.code, 'FAILED');
  }
});

void test('logs --json writes a usage failure document', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gyb-legacy-logs-usage-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let stdout = '';
  const stderr: string[] = [];
  const code = await runCli(
    ['logs', '--role', 'buyer', '--json', '--limit', '0'],
    {
      env: { GYBLOS_HOME: root },
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => stderr.push(text),
    },
  );
  assert.equal(code, 1);
  assert.deepEqual(stderr, []);
  assert.equal(documentOf(stdout).code, 'CLI_USAGE');
  assert.equal(detailOf(stdout).code, 'LOGS_USAGE');
});

void test('logs --json writes a read failure document', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gyb-legacy-logs-read-'));
  const file = join(root, 'not-a-home');
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(file, '');
  let stdout = '';
  const stderr: string[] = [];
  const code = await runCli(['logs', '--role', 'buyer', '--json'], {
    env: { GYBLOS_HOME: file },
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => stderr.push(text),
  });
  assert.equal(code, 1);
  assert.deepEqual(stderr, []);
  assert.equal(documentOf(stdout).code, 'CLI_PRIVATE_FILE_UNREADABLE');
  assert.equal(detailOf(stdout).code, 'DIAGNOSTICS_UNAVAILABLE');
});

void test('seller promo list --json writes the rows inside one success document', async (t) => {
  const fixture = await sellerHome();
  t.after(() => rm(fixture.root, { recursive: true, force: true }));
  const listed = capture();
  assert.equal(
    await promoCommand([SELLER_PROMO_COMMANDS.LIST, '--json'], {
      env: fixture.environment,
      stdout: listed.deps.out,
      stderr: listed.deps.err,
    }),
    0,
  );
  assert.deepEqual(listed.err, []);
  assert.deepEqual(payloadOf(listed.out.join('')), []);
});

void test('seller promo list --json writes a usage failure document', async (t) => {
  const fixture = await sellerHome();
  t.after(() => rm(fixture.root, { recursive: true, force: true }));
  const listed = capture();
  assert.equal(
    await promoCommand([SELLER_PROMO_COMMANDS.LIST, 'extra', '--json'], {
      env: fixture.environment,
      stdout: listed.deps.out,
      stderr: listed.deps.err,
    }),
    1,
  );
  assert.deepEqual(listed.err, []);
  assert.equal(documentOf(listed.out.join('')).code, 'CLI_USAGE');
  assert.equal(detailOf(listed.out.join('')).code, 'PROMO_BATCH_USAGE');
});

void test('seller promo list --json writes a failure document for a corrupt batch file', async (t) => {
  const fixture = await sellerHome();
  t.after(() => rm(fixture.root, { recursive: true, force: true }));
  await writeFile(
    rolePathIn(fixture.environment, 'seller', ROLE_FILES.sellerPromoBatches),
    'not json\n',
    { mode: 0o600 },
  );
  const listed = capture();
  assert.equal(
    await promoCommand([SELLER_PROMO_COMMANDS.LIST, '--json'], {
      env: fixture.environment,
      stdout: listed.deps.out,
      stderr: listed.deps.err,
    }),
    1,
  );
  assert.deepEqual(listed.err, []);
  assert.equal(
    documentOf(listed.out.join('')).code,
    'CLI_PRIVATE_FILE_UNREADABLE',
  );
  assert.equal(detailOf(listed.out.join('')).code, 'PROMO_BATCHES_UNAVAILABLE');
});
