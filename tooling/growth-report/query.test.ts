import assert from 'node:assert/strict';
import test from 'node:test';

import { GROWTH_ERRORS, GROWTH_SOURCES } from './constants';
import { GrowthReportError } from './errors';
import {
  assertReadOnlySql,
  d1Rows,
  parseD1Rows,
  runWrangler,
  type WranglerRun,
} from './query';

const REPO = '/repo';
const SQL = 'SELECT COUNT(*) AS n FROM collector_receipts';

void test('one read-only SELECT is accepted, with an optional trailing semicolon', () => {
  assert.doesNotThrow(() => assertReadOnlySql(SQL));
  assert.doesNotThrow(() => assertReadOnlySql(`  select a from t ;  `));
});

void test('writes, pragmas, attachments and extra statements are refused', () => {
  for (const sql of [
    'INSERT INTO t VALUES (1)',
    'UPDATE t SET a = 1',
    'DELETE FROM t',
    'DROP TABLE t',
    'PRAGMA table_info(t)',
    "ATTACH DATABASE 'x' AS y",
    'VACUUM',
    'SELECT 1; DELETE FROM t',
    'WITH x AS (SELECT 1) DELETE FROM t',
  ]) {
    assert.throws(
      () => assertReadOnlySql(sql),
      (error: unknown) =>
        error instanceof GrowthReportError &&
        error.message === GROWTH_ERRORS.readOnly,
      sql,
    );
  }
});

void test('a D1 query runs through Wrangler in the app directory with a local or remote target', () => {
  const calls: {
    args: readonly string[];
    cwd: string;
    env: NodeJS.ProcessEnv;
  }[] = [];
  const run: WranglerRun = (_file, args, options) => {
    calls.push({ args, cwd: options.cwd, env: options.env });
    return '[{"results":[{"n":2}],"success":true}]';
  };
  assert.deepEqual(
    d1Rows(GROWTH_SOURCES.collector, SQL, { kind: 'remote' }, run, REPO),
    [{ n: 2 }],
  );
  assert.deepEqual(calls[0]!.args.slice(-9), [
    'd1',
    'execute',
    'gyblos-collector-mainnet',
    '--remote',
    '--env',
    'mainnet',
    '--json',
    '--command',
    SQL,
  ]);
  assert.equal(calls[0]!.cwd, `${REPO}/apps/metrics-collector`);
  assert.equal(calls[0]!.env.WRANGLER_SEND_METRICS, 'false');
  assert.equal(calls[0]!.env.CLOUDFLARE_ENV, undefined);

  d1Rows(
    GROWTH_SOURCES.buyerAuth,
    SQL,
    { kind: 'local', persistTo: '/tmp/persist' },
    run,
    REPO,
  );
  assert.deepEqual(calls[1]!.args.slice(-7), [
    'gyblos-buyer-auth',
    '--local',
    '--persist-to',
    '/tmp/persist',
    '--json',
    '--command',
    SQL,
  ]);
  assert.equal(calls[1]!.cwd, `${REPO}/apps/buyer-auth`);

  d1Rows(
    { ...GROWTH_SOURCES.credits, config: '/private/credits.json' },
    SQL,
    { kind: 'remote' },
    run,
    REPO,
  );
  assert.deepEqual(calls[2]!.args.slice(-7), [
    'gyblos-credits-mainnet',
    '--remote',
    '--config',
    '/private/credits.json',
    '--json',
    '--command',
    SQL,
  ]);
  assert.equal(calls[2]!.cwd, `${REPO}/apps/free-credits`);
});

void test('a Wrangler failure throws a static message that quotes no SQL', () => {
  const run: WranglerRun = () => {
    throw new Error('SELECT secret_column FROM t failed');
  };
  assert.throws(
    () =>
      d1Rows(
        GROWTH_SOURCES.credits,
        'SELECT secret_column FROM t',
        { kind: 'remote' },
        run,
        REPO,
      ),
    (error: unknown) =>
      error instanceof GrowthReportError &&
      error.message === GROWTH_ERRORS.wrangler,
  );
});

void test('Wrangler JSON rows are parsed and any other shape is refused', () => {
  assert.deepEqual(parseD1Rows('[{"results":[{"a":1}],"success":true}]'), [
    { a: 1 },
  ]);
  assert.deepEqual(parseD1Rows('[{"results":[],"success":true}]'), []);
  for (const text of ['{"results":[]}', 'not json', '[{"success":true}]']) {
    assert.throws(
      () => parseD1Rows(text),
      (error: unknown) =>
        error instanceof GrowthReportError &&
        error.message === GROWTH_ERRORS.wranglerOutput,
      text,
    );
  }
});

void test('the Wrangler runner passes output above the default one-megabyte buffer', () => {
  const size = 2 * 1024 * 1024;
  const output = runWrangler(
    process.execPath,
    ['-e', `process.stdout.write('x'.repeat(${size}))`],
    { cwd: process.cwd(), env: process.env },
  );
  assert.equal(output.length, size);
});

void test('the Wrangler runner captures its stderr instead of writing it to the terminal', () => {
  let stderr = '';
  try {
    runWrangler(
      process.execPath,
      ['-e', "process.stderr.write('canary-stderr'); process.exit(1)"],
      { cwd: process.cwd(), env: process.env },
    );
  } catch (error) {
    stderr =
      error instanceof Error && 'stderr' in error ? String(error.stderr) : '';
  }
  assert.match(stderr, /canary-stderr/);
});
