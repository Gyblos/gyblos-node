import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  CLI_COMMAND_TABLES,
  CLI_E2E_EXCEPTION_KINDS,
  cliCommandPaths,
  cliE2eCoverageIssues,
  cliE2eFiles,
  type CliE2eCoverage,
} from './cli-e2e-coverage';
import { CLI_E2E_COVERAGE } from './cli-e2e-coverage-manifest';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LAB = 'tests/lab/cli-e2e-renewal.test.ts';
const HELPER = 'tests/support/cli-e2e-host.ts';
const REASON =
  'The concrete blocker that keeps this command without an end-to-end test.';

const files = new Map<string, string>([
  [
    LAB,
    "import { cliE2eHost } from '../support/cli-e2e-host';\nawait cliE2eHost(['buyer', 'chat']);\n",
  ],
  [HELPER, "export const init = run(['buyer', 'init']);\n"],
]);

function coverage(
  tests: Readonly<Record<string, readonly string[]>>,
  exceptions: CliE2eCoverage['exceptions'] = {},
): CliE2eCoverage {
  return { tests, exceptions };
}

void test('a command with no end-to-end test and no reviewed exception is reported', () => {
  const issues = cliE2eCoverageIssues(
    ['buyer chat', 'buyer sellers'],
    coverage({ 'buyer chat': [LAB] }),
    files,
  );
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /^buyer sellers: .*no CLI E2E test/);
});

void test('a covered command passes when its test file runs every word of it', () => {
  assert.deepEqual(
    cliE2eCoverageIssues(
      ['buyer chat'],
      coverage({ 'buyer chat': [LAB] }),
      files,
    ),
    [],
  );
});

void test('a covering test file must run every word of the command', () => {
  const issues = cliE2eCoverageIssues(
    ['buyer withdraw'],
    coverage({ 'buyer withdraw': [LAB] }),
    files,
  );
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /^buyer withdraw: .*does not run it/);
});

void test('a command inside test.skip or test.todo does not cover the command', () => {
  const skipped = new Map<string, string>([
    [
      LAB,
      "void test.skip('renewal', async () => {\n  await buyer.run(['buyer', 'chat']);\n});\n",
    ],
  ]);
  const issues = cliE2eCoverageIssues(
    ['buyer chat'],
    coverage({ 'buyer chat': [LAB] }),
    skipped,
  );
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /^buyer chat: .*does not run it/);
});

void test('a support helper imported but never used does not cover the command', () => {
  const unused = new Map<string, string>([
    [
      LAB,
      "import { init } from '../support/cli-e2e-host';\nawait buyer.run(['buyer', 'chat']);\n",
    ],
    [HELPER, "export const init = run(['buyer', 'init']);\n"],
  ]);
  const issues = cliE2eCoverageIssues(
    ['buyer init'],
    coverage({ 'buyer init': [HELPER] }),
    unused,
  );
  assert.equal(issues.length, 1);
  assert.match(
    issues[0] ?? '',
    /^buyer init: .*is not imported by any CLI E2E lab test/,
  );
});

void test('a command word mentioned in a constant does not cover the command', () => {
  const mentioned = new Map<string, string>([
    [LAB, "const MENTIONS = ['buyer', 'chat'];\nexport { MENTIONS };\n"],
  ]);
  const issues = cliE2eCoverageIssues(
    ['buyer chat'],
    coverage({ 'buyer chat': [LAB] }),
    mentioned,
  );
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /^buyer chat: .*does not run it/);
});

void test('a command in a test whose options skip it does not cover the command', () => {
  const gated = new Map<string, string>([
    [
      LAB,
      "void test('renewal', { skip: NATIVE.transportSkip }, async () => {\n  await buyer.run(['buyer', 'chat']);\n});\n",
    ],
  ]);
  const issues = cliE2eCoverageIssues(
    ['buyer chat'],
    coverage({ 'buyer chat': [LAB] }),
    gated,
  );
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /^buyer chat: .*does not run it/);
});

void test('a command in a test whose options set skip to false covers the command', () => {
  const ungated = new Map<string, string>([
    [
      LAB,
      "import test from 'node:test';\nvoid test('renewal', { skip: false }, async () => {\n  await buyer.run(['buyer', 'chat']);\n});\n",
    ],
  ]);
  assert.deepEqual(
    cliE2eCoverageIssues(
      ['buyer chat'],
      coverage({ 'buyer chat': [LAB] }),
      ungated,
    ),
    [],
  );
});

void test('a command passed to console or assert does not cover the command', () => {
  const printed = new Map<string, string>([
    [
      LAB,
      "console.log(['buyer', 'chat']);\nassert.deepEqual(out, ['buyer', 'chat']);\n",
    ],
  ]);
  const issues = cliE2eCoverageIssues(
    ['buyer chat'],
    coverage({ 'buyer chat': [LAB] }),
    printed,
  );
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /^buyer chat: .*does not run it/);
});

void test('a command run inside an assertion still covers the command', () => {
  const asserted = new Map<string, string>([
    [LAB, "assert.equal(await buyer.run(['buyer', 'chat']), 0);\n"],
  ]);
  assert.deepEqual(
    cliE2eCoverageIssues(
      ['buyer chat'],
      coverage({ 'buyer chat': [LAB] }),
      asserted,
    ),
    [],
  );
});

void test('a covering file must be a CLI E2E file that exists', () => {
  const outside = cliE2eCoverageIssues(
    ['buyer chat'],
    coverage({ 'buyer chat': ['tests/buyer-chat-cli.test.ts'] }),
    files,
  );
  assert.match(outside[0] ?? '', /^buyer chat: .*is not a CLI E2E file/);
  const missing = cliE2eCoverageIssues(
    ['buyer chat'],
    coverage({ 'buyer chat': ['tests/lab/cli-e2e-gone.test.ts'] }),
    files,
  );
  assert.match(missing[0] ?? '', /^buyer chat: .*does not exist/);
});

void test('a support helper counts only when a CLI E2E lab test imports it', () => {
  assert.deepEqual(
    cliE2eCoverageIssues(
      ['buyer init'],
      coverage({ 'buyer init': [HELPER] }),
      files,
    ),
    [],
  );
  const orphaned = new Map<string, string>([
    [HELPER, "export const init = run(['buyer', 'init']);\n"],
  ]);
  const issues = cliE2eCoverageIssues(
    ['buyer init'],
    coverage({ 'buyer init': [HELPER] }),
    orphaned,
  );
  assert.match(
    issues[0] ?? '',
    /^buyer init: .*is not imported by any CLI E2E lab test/,
  );
});

void test('an exception needs a reason that says why', () => {
  const short = cliE2eCoverageIssues(
    ['buyer agent'],
    coverage(
      {},
      {
        'buyer agent': {
          kind: CLI_E2E_EXCEPTION_KINDS.PENDING,
          reason: 'tbd',
        },
      },
    ),
    files,
  );
  assert.match(short[0] ?? '', /^buyer agent: .*reason/);
  assert.deepEqual(
    cliE2eCoverageIssues(
      ['buyer agent'],
      coverage(
        {},
        {
          'buyer agent': {
            kind: CLI_E2E_EXCEPTION_KINDS.PENDING,
            reason: REASON,
          },
        },
      ),
      files,
    ),
    [],
  );
});

void test('a command cannot be both covered and excepted', () => {
  const issues = cliE2eCoverageIssues(
    ['buyer chat'],
    coverage(
      { 'buyer chat': [LAB] },
      {
        'buyer chat': {
          kind: CLI_E2E_EXCEPTION_KINDS.PENDING,
          reason: REASON,
        },
      },
    ),
    files,
  );
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /^buyer chat: .*both/);
});

void test('a mapping or exception for a command that no table lists is stale', () => {
  const issues = cliE2eCoverageIssues(
    ['buyer chat'],
    coverage({ 'buyer chat': [LAB], 'buyer removed': [LAB] }),
    files,
  );
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /^buyer removed: .*not a CLI command/);
});

void test('a duplicate command path is reported', () => {
  const issues = cliE2eCoverageIssues(
    ['buyer chat', 'buyer chat'],
    coverage({ 'buyer chat': [LAB] }),
    files,
  );
  assert.ok(issues.some((issue) => /buyer chat: .*duplicate/.test(issue)));
});

void test('the command list is derived from the command tables', () => {
  const paths = cliCommandPaths();
  for (const command of [
    'setup',
    'tokenizer',
    '--version',
    'service-run',
    'logs',
    'doctor',
    'config validate',
    'seller start',
    'seller init',
    'seller status',
    'seller update',
    'seller register',
    'seller rpc',
    'seller rpc set',
    'seller rpc reset',
    'seller verify github',
    'seller promo mint',
    'seller promo list',
    'seller name',
    'seller service install',
    'seller service uninstall',
    'seller service restart',
    'buyer start',
    'buyer channels',
    'buyer channels close',
    'buyer when-exhausted',
    'buyer max-channels',
    'buyer code',
    'buyer update',
  ])
    assert.ok(paths.includes(command), `${command} is missing`);
  for (const group of [
    'seller',
    'buyer',
    'config',
    'seller service',
    'seller promo',
    'seller verify',
  ])
    assert.ok(!paths.includes(group), `${group} is a group, not a command`);
  assert.equal(new Set(paths).size, paths.length);
});

void test('a word added to a command table becomes a command that needs coverage', () => {
  const extended = {
    ...CLI_COMMAND_TABLES,
    seller: { ...CLI_COMMAND_TABLES.seller, FAKE: 'fake' },
  };
  assert.ok(cliCommandPaths(extended).includes('seller fake'));
});

void test('the checked-in manifest accounts for every derived CLI command', async () => {
  const commands = cliCommandPaths();
  assert.notEqual(commands.length, 0);
  assert.deepEqual(
    cliE2eCoverageIssues(commands, CLI_E2E_COVERAGE, await cliE2eFiles(ROOT)),
    [],
  );
});

void test('cliE2eFiles reads only regular CLI E2E lab tests and CLI E2E support helpers', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-cli-e2e-coverage-'));
  try {
    await mkdir(join(root, 'tests', 'lab'), { recursive: true });
    await mkdir(join(root, 'tests', 'support'), { recursive: true });
    await writeFile(join(root, 'tests', 'lab', 'cli-e2e-one.test.ts'), 'a');
    await writeFile(join(root, 'tests', 'lab', 'other.test.ts'), 'b');
    await writeFile(join(root, 'tests', 'support', 'cli-e2e-helper.ts'), 'c');
    await writeFile(join(root, 'tests', 'support', 'fake-openai.ts'), 'd');
    const found = await cliE2eFiles(root);
    assert.deepEqual([...found.keys()].sort(), [
      'tests/lab/cli-e2e-one.test.ts',
      'tests/support/cli-e2e-helper.ts',
    ]);
    assert.equal(found.get('tests/lab/cli-e2e-one.test.ts'), 'a');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

void test('cliE2eFiles refuses a CLI E2E file that is a symbolic link instead of skipping it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-cli-e2e-linked-'));
  try {
    await mkdir(join(root, 'tests', 'lab'), { recursive: true });
    await writeFile(join(root, 'outside.ts'), 'e');
    await symlink(
      join(root, 'outside.ts'),
      join(root, 'tests', 'lab', 'cli-e2e-linked.test.ts'),
    );
    await assert.rejects(cliE2eFiles(root), /cli-e2e-linked\.test\.ts/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

void test('cliE2eFiles refuses a test directory that is a symbolic link', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-cli-e2e-link-'));
  try {
    const outside = join(root, 'outside');
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, 'cli-e2e-one.test.ts'), 'a');
    await mkdir(join(root, 'tests', 'support'), { recursive: true });
    await symlink(outside, join(root, 'tests', 'lab'));
    await assert.rejects(cliE2eFiles(root), /real directory/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
