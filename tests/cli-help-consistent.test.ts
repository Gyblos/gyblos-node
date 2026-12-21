import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { UPDATE } from '../apps/node/src/cli-update';

const GUARD = pathToFileURL(resolve('tests/support/cli-help-guard.ts')).href;

const HELP_PATHS: readonly (readonly string[])[] = [
  ['seller'],
  ['seller', 'init'],
  ['seller', 'start'],
  ['seller', 'status'],
  ['seller', 'register'],
  ['seller', 'update'],
  ['seller', 'rpc'],
  ['seller', 'verify', 'github'],
  ['seller', 'promo'],
  ['seller', 'name'],
  ['seller', 'service', 'install'],
  ['setup'],
  ['tokenizer'],
  ['doctor'],
  ['logs'],
  ['config', 'validate'],
  ['buyer'],
  ['buyer', 'start'],
  ['buyer', 'free'],
  ['buyer', 'chat'],
  ['buyer', 'init'],
  ['buyer', 'setup'],
  ['buyer', 'auto'],
  ['buyer', 'when-exhausted'],
  ['buyer', 'max-channels'],
  ['buyer', 'max'],
  ['buyer', 'balance'],
  ['buyer', 'sellers'],
  ['buyer', 'channels'],
  ['buyer', 'channels', 'close'],
  ['buyer', 'code'],
  ['buyer', 'agent'],
  ['buyer', 'withdraw'],
  ['buyer', 'update'],
  ['buyer', 'login'],
  ['buyer', 'whoami'],
  ['buyer', 'logout'],
];
const SHORT_FLAG_PATHS: readonly (readonly string[])[] = [
  ['seller', 'init'],
  ['buyer', 'chat'],
  ['buyer', 'setup'],
  ['buyer', 'init'],
  ['doctor'],
];

interface Sandbox {
  directory: string;
  home: string;
  log: string;
}

async function sandbox(): Promise<Sandbox> {
  const directory = await mkdtemp(join(tmpdir(), 'cli-help-'));
  return {
    directory,
    home: join(directory, 'home'),
    log: join(directory, 'network.log'),
  };
}

function run(
  box: Sandbox,
  args: readonly string[],
  extra: Readonly<Record<string, string>> = {},
) {
  return spawnSync(
    process.execPath,
    ['--import', 'tsx', '--import', GUARD, 'apps/node/src/bin.ts', ...args],
    {
      env: {
        PATH: process.env.PATH,
        HOME: box.directory,
        GYBLOS_HOME: box.home,
        GYBLOS_HELP_GUARD_LOG: box.log,
        ...extra,
      },
      encoding: 'utf8',
      input: '',
      timeout: 60_000,
    },
  );
}

async function filesUnder(directory: string) {
  try {
    return await readdir(directory, { recursive: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

void test('every command answers --help and -h with its usage, exit 0, and no network, prompt or write', async (t) => {
  const failures: string[] = [];
  const cases = [
    ...HELP_PATHS.map((path) => ({ path, flag: '--help' })),
    ...SHORT_FLAG_PATHS.map((path) => ({ path, flag: '-h' })),
  ];
  for (const { path, flag } of cases) {
    const box = await sandbox();
    t.after(() => rm(box.directory, { recursive: true, force: true }));
    const result = run(box, [...path, flag]);
    const label = `${path.join(' ')} ${flag}`;
    if (result.status !== 0) failures.push(`${label}: exit ${result.status}`);
    if (!result.stdout.includes(`gyblos ${path.join(' ')}`))
      failures.push(`${label}: usage does not name the command`);
    if (result.stderr !== '')
      failures.push(
        `${label}: stderr ${JSON.stringify(result.stderr.slice(0, 120))}`,
      );
    if (existsSync(box.log)) failures.push(`${label}: network call`);
    if ((await filesUnder(box.directory)).length !== 0)
      failures.push(`${label}: wrote files`);
  }
  assert.deepEqual(failures, []);
});

void test('help with --json returns one success document that carries the usage', async (t) => {
  const box = await sandbox();
  t.after(() => rm(box.directory, { recursive: true, force: true }));
  const result = run(box, ['buyer', 'chat', '--help', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const document = JSON.parse(result.stdout) as {
    ok: boolean;
    data: { usage: string };
  };
  assert.equal(document.ok, true);
  assert.match(document.data.usage, /gyblos buyer chat/);
  assert.equal(existsSync(box.log), false);
});

void test('buyer setup help does not download the tokenizer, and bad setup options are refused before any work', async (t) => {
  const box = await sandbox();
  t.after(() => rm(box.directory, { recursive: true, force: true }));
  const help = run(box, ['buyer', 'setup', '--help']);
  assert.equal(help.status, 0, help.stderr);
  assert.equal(existsSync(box.log), false, 'help reached the network');
  const refused = run(box, ['buyer', 'setup', '--bogus']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /gyblos buyer setup/);
  assert.equal(existsSync(box.log), false, 'refusal reached the network');
  assert.equal((await filesUnder(box.directory)).length, 0);
});

void test('setup refuses an unknown option with its usage, before any work', async (t) => {
  const box = await sandbox();
  t.after(() => rm(box.directory, { recursive: true, force: true }));
  const refused = run(box, ['setup', '--bogus']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /^Usage: gyblos setup /m);
  assert.doesNotMatch(refused.stderr, /node:internal/);
  assert.equal(existsSync(box.log), false, 'refusal reached the network');
  assert.equal((await filesUnder(box.directory)).length, 0);
});

void test('help skips the release update reminder, which calls the network in release builds', async (t) => {
  const box = await sandbox();
  t.after(() => rm(box.directory, { recursive: true, force: true }));
  const result = run(box, ['seller', 'status', '--help'], {
    [UPDATE.versionEnv]: '0.0.1',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(box.log), false, 'help called the release check');
});
