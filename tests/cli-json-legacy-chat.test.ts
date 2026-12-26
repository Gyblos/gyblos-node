import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';

import { ROLE_FILES, rolePathIn } from '@gyblos/config/home';
import { main as chatMain, chatSession } from '@gyblos/node-app/buyer-chat-cli';
import { runCli } from '@gyblos/node-app/cli';
import {
  DIAGNOSTIC_CAUSES,
  DIAGNOSTIC_FORMAT,
  DIAGNOSTIC_LEVELS,
  DIAGNOSTIC_OUTCOMES,
} from '@gyblos/runtime/constants';
import { createDiagnosticLog } from '@gyblos/runtime/diagnostics';

import { detailOf, documentOf } from './support/cli-json-document';

const noRequest: typeof fetch = async () => assert.fail('no request expected');

const firstDocument = (output: readonly string[]) =>
  output
    .join('')
    .split('\n')
    .find((line) => line.startsWith('{')) ?? '';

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
  const document = documentOf(firstDocument(output));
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
  const document = documentOf(firstDocument(output));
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
  await chatMain(
    {
      start: async () => {
        throw new Error('synthetic');
      },
      input: Readable.from([]),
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

function fixedRecord(
  id: string,
  correlationId: string,
): Parameters<ReturnType<typeof createDiagnosticLog>['write']>[0] {
  return {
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
  };
}

void test('logs --json writes one success document per record, one line each', async (t) => {
  const root = await mkdtemp(
    join(await realpath(tmpdir()), 'gyb-legacy-logs-json-'),
  );
  const environment = { GYBLOS_HOME: root };
  t.after(() => rm(root, { recursive: true, force: true }));
  const log = createDiagnosticLog(
    rolePathIn(environment, 'buyer', ROLE_FILES.diagnostics),
  );
  log.write(
    fixedRecord(
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
    ),
  );
  log.write(
    fixedRecord(
      '33333333-3333-4333-8333-333333333333',
      '44444444-4444-4444-8444-444444444444',
    ),
  );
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

void test('buyer chat --json writes a failure document for an uncertain turn without a code', async () => {
  const output: string[] = [];
  const exit = await chatSession({
    model: 'synthetic',
    maxTokens: 8,
    maxAtomic: '0',
    request: noRequest,
    read: async () => 'hello',
    write: (text) => output.push(text),
    json: true,
    turn: async () => ({
      status: 'uncertain' as const,
      neverSent: true,
      payment: { verdict: 'pending', charged: '10', refunded: null },
    }),
  });
  assert.equal(exit?.exitCode, undefined);
  const document = documentOf(firstDocument(output));
  assert.equal(document.ok, false);
  assert.equal(document.code, 'CLI_REMOTE_FAILED');
  assert.deepEqual(document.detail, {
    code: null,
    gyblos_never_sent: true,
    payment: { verdict: 'pending', charged: '10', refunded: null },
  });
});
