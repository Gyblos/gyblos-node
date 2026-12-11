import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  argumentTableIssues,
  argvDispatchIssues,
  cliArgvSources,
  type CliArgumentTable,
} from './cli-argv-dispatch';
import { cliCommandPaths } from './cli-e2e-coverage';
import {
  CLI_ARGUMENT_TABLES,
  CLI_ARGV_COMMAND_TABLES,
} from './cli-e2e-coverage-manifest';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FILE = 'apps/node/src/example.ts';
const APPROVED = ['SELLER_COMMANDS', 'HELP_FLAGS'];
const REASON =
  'Flags of the example command; they are options, not command words.';

function issuesFor(source: string, approved = APPROVED): string[] {
  return argvDispatchIssues(new Map([[FILE, source]]), approved);
}

void test('a command-line argument compared with a string literal is reported at its line', () => {
  const issues = issuesFor("const x = 1;\nif (args[0] === 'off') run();\n");
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /^apps\/node\/src\/example\.ts:2: .*'off'/);
});

void test('a switch on a command with a literal case is reported', () => {
  const issues = issuesFor(
    "switch (command) {\n  case 'status':\n    break;\n}\n",
  );
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /:2: .*'status'/);
});

void test('a joined command path compared with a literal is reported', () => {
  const issues = issuesFor(
    "if (positionals.join(' ') === 'seller register') run();\n",
  );
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /'seller register'/);
});

void test('a template of approved members passes, and literal text in it is reported', () => {
  assert.deepEqual(
    issuesFor(
      'if (positionals.join(" ") === `${SELLER_COMMANDS.INIT} ${SELLER_COMMANDS.REGISTER}`) run();\n',
    ),
    [],
  );
  const issues = issuesFor(
    'if (positionals.join(" ") === `seller ${SELLER_COMMANDS.REGISTER}`) run();\n',
  );
  assert.equal(issues.length, 1);
});

void test('a member of a table that is not approved is reported', () => {
  const issues = issuesFor('if (args[0] === OTHER_COMMANDS.START) run();\n');
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /OTHER_COMMANDS\.START/);
});

void test('a string constant declared in the same file is reported when compared with an argument', () => {
  const issues = issuesFor(
    "const WORD = 'status';\nif (args[0] === WORD) run();\n",
  );
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /:2: .*WORD/);
});

void test('a callback parameter compared with an argument passes, since its values come from a table', () => {
  assert.deepEqual(
    issuesFor(
      'Object.values(SELLER_COMMANDS).find((name) => name === args[0]);\n',
    ),
    [],
  );
});

void test('approved members, undefined and null pass', () => {
  assert.deepEqual(
    issuesFor(
      'if (args[0] === SELLER_COMMANDS.INIT || args[1] === undefined || rest[0] !== null) run();\n',
    ),
    [],
  );
});

void test('comparisons that do not read command-line arguments are ignored', () => {
  assert.deepEqual(
    issuesFor(
      "if (mode === 'json' || args.length === 1 || typeof value === 'string') run();\n",
    ),
    [],
  );
});

void test('a literal passed to includes on command-line arguments is reported', () => {
  assert.equal(issuesFor("if (args.includes('--help')) run();\n").length, 1);
  assert.deepEqual(
    issuesFor('if (args.includes(HELP_FLAGS.LONG)) run();\n'),
    [],
  );
});

void test('the checked-in CLI sources compare command-line arguments only with approved tables', async () => {
  const approved = [
    ...CLI_ARGV_COMMAND_TABLES,
    ...CLI_ARGUMENT_TABLES.map((table) => table.name),
  ];
  assert.deepEqual(
    argvDispatchIssues(await cliArgvSources(ROOT), approved),
    [],
  );
});

void test('an argument value that is a command word is reported', () => {
  const tables: readonly CliArgumentTable[] = [
    { name: 'HIDDEN', values: { STATUS: 'status' }, reason: REASON },
  ];
  const issues = argumentTableIssues(tables, new Set(['status', 'start']));
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /^HIDDEN: 'status' is a command word/);
});

void test('argument values that are not command words pass, and numbers are ignored', () => {
  const tables: readonly CliArgumentTable[] = [
    {
      name: 'FLAGS',
      values: { JSON: '--json', LIMIT: 3 },
      reason: REASON,
    },
  ];
  assert.deepEqual(argumentTableIssues(tables, new Set(['status'])), []);
});

void test('an argument table needs a reason that says why it is not a command', () => {
  const tables: readonly CliArgumentTable[] = [
    { name: 'FLAGS', values: { JSON: '--json' }, reason: 'tbd' },
  ];
  const issues = argumentTableIssues(tables, new Set());
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /^FLAGS: .*reason/);
});

void test('cliArgvSources reads the CLI TypeScript sources and skips tests and symlinks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-cli-argv-'));
  try {
    const source = join(root, 'apps', 'node', 'src');
    await mkdir(source, { recursive: true });
    await writeFile(join(source, 'example.ts'), 'export {};\n');
    await writeFile(join(source, 'example.test.ts'), 'export {};\n');
    await writeFile(join(source, 'notes.md'), 'notes\n');
    await writeFile(join(root, 'outside.ts'), 'export {};\n');
    await symlink(join(root, 'outside.ts'), join(source, 'linked.ts'));
    const found = await cliArgvSources(root);
    assert.deepEqual([...found.keys()], ['apps/node/src/example.ts']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

void test('the argument tables never contain a command word of the derived list', () => {
  const words = new Set(cliCommandPaths().flatMap((path) => path.split(' ')));
  assert.deepEqual(argumentTableIssues(CLI_ARGUMENT_TABLES, words), []);
});
