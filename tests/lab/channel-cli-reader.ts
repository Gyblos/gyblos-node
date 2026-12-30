import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cp,
  mkdir,
  mkdtempDisposable,
  realpath,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, sep } from 'node:path';
import { before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

import {
  candidate,
  createPool,
  digest,
  releasedPoolWriter,
} from '../support/channel-release-pool';

const version = '0.1.0-beta.21';
const sandbox = [
  '(version 1)(allow default)(deny network*)',
  '(deny file-read-data (subpath "/Users"))',
  '(allow file-read-data (subpath (param "NODE_HOME")))',
  '(allow file-read-data (subpath (param "SOURCE")))',
  '(deny file-read-data (subpath (param "ORIGINAL")) (regex #"/[.]local(/|$)"))',
  '(deny file-write*)',
  '(allow file-write* (subpath (param "WORK")) (literal "/dev/null"))',
].join('');
type Program = { file: string; args: string[] };
let released: typeof candidate;
let prior: Program;
let next: Program;

async function executable(path: string | undefined) {
  assert.ok(
    path && isAbsolute(path) && !path.split(sep).includes('.local'),
    'Supply a verified absolute CLI path under a temporary directory',
  );
  const file = await realpath(path);
  assert.ok(!file.split(sep).includes('.local'));
  return { file, args: [] };
}

before(async () => {
  assert.equal(process.platform, 'darwin', 'Use macOS for the network sandbox');
  prior = await executable(process.env.GYBLOS_LAB_BETA21_CLI);
  next = process.env.GYBLOS_LAB_CANDIDATE_CLI
    ? await executable(process.env.GYBLOS_LAB_CANDIDATE_CLI)
    : {
        file: process.execPath,
        args: [
          '--import',
          import.meta.resolve('tsx'),
          fileURLToPath(new URL('../../apps/node/src/bin.ts', import.meta.url)),
        ],
      };
  assert.notEqual(next.file, prior.file, 'Use distinct buyer CLIs');
  released = await releasedPoolWriter();
});

async function read(program: Program, original: string, expected: string) {
  await using run = await mkdtempDisposable(join(tmpdir(), 'gyb-cli-copy-'));
  const area = await realpath(run.path);
  const home = join(area, 'buyer-home');
  await cp(original, home, {
    recursive: true,
    errorOnExist: true,
    force: false,
  });
  assert.equal(await digest(home), expected);
  const user = join(area, 'user');
  await mkdir(user, { mode: 0o700 });
  const npmrc = join(area, 'npmrc');
  await writeFile(npmrc, '', { mode: 0o600 });
  const source =
    program === next && program.args.length
      ? fileURLToPath(new URL('../../', import.meta.url))
      : area;
  const invoke = (args: string[]) => {
    const child = spawnSync(
      '/usr/bin/sandbox-exec',
      [
        '-D',
        'NODE_HOME=' + dirname(dirname(process.execPath)),
        '-D',
        'SOURCE=' + source,
        '-D',
        'ORIGINAL=' + original,
        '-D',
        'WORK=' + area,
        '-p',
        sandbox,
        program.file,
        ...program.args,
        ...args,
      ],
      {
        cwd: area,
        timeout: 45000,
        encoding: 'utf8',
        env: {
          HOME: user,
          TMPDIR: area,
          GYBLOS_HOME: home,
          GYBLOS_LAB_HOME: join(area, 'lab'),
          NPM_CONFIG_USERCONFIG: npmrc,
          NPM_CONFIG_OFFLINE: 'true',
          NPM_CONFIG_IGNORE_SCRIPTS: 'true',
          PATH: dirname(process.execPath) + ':/usr/bin:/bin',
        },
      },
    );
    assert.equal(child.status, 0, 'CLI process failed: ' + args.join(' '));
    assert.equal(child.stderr.length, 0, 'Unexpected diagnostic on stderr');
    return child.stdout;
  };
  if (program === prior) assert.equal(invoke(['--version']).trim(), version);
  else if (!program.args.length) {
    const observed = invoke(['--version']).trim();
    assert.match(observed, /^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.+-]+)?$/u);
    assert.notEqual(
      observed,
      version,
      'A second copy of beta 21 cannot verify the candidate',
    );
  }
  const answer: unknown = JSON.parse(invoke(['buyer', 'channels', '--json']));
  assert.equal(
    await digest(home),
    expected,
    'CLI changed its own journal copy',
  );
  return answer;
}

for (const writer of ['beta21', 'candidate'] as const)
  for (const uncertain of [false, true])
    void test(
      'CLI readers preserve ' +
        writer +
        ' session/6 ' +
        (uncertain ? 'uncertain' : 'open') +
        ' channels',
      async () => {
        await using area = await mkdtempDisposable(
          join(tmpdir(), 'gyb-cli-reader-'),
        );
        const original = await realpath(area.path);
        const expected = await createPool(
          writer === 'beta21' ? released : candidate,
          original,
          uncertain,
        );
        assert.equal(
          expected.data.channels[0]!.returnsAtomic,
          uncertain ? null : '9920',
        );
        const before = await digest(original);
        const old = await read(prior, original, before);
        assert.ok(
          isDeepStrictEqual(old, expected),
          'Official beta 21 listing mismatch',
        );
        const newer = await read(next, original, before);
        assert.ok(
          isDeepStrictEqual(newer, old),
          'Candidate listing differs from beta 21',
        );
        assert.equal(await digest(original), before);
      },
    );
