import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { cliCommandPaths } from './cli-e2e-coverage';
import {
  CLI_ARGUMENT_TABLES,
  CLI_WORD_OWNERS,
  cliWords,
} from './cli-e2e-coverage-manifest';
import { CLI_LITERAL_SITES } from './cli-literal-sites';
import {
  argumentTableIssues,
  cliOwnerSources,
  cliSourceFiles,
  literalWordIssues,
  wordOwnerIssues,
  type CliArgumentTable,
  type CliLiteralSite,
  type CliTableOwner,
} from './cli-literal-words';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FILE = 'apps/node/src/example.ts';
const OWNER = 'apps/node/src/owner.ts';
const OWNERS: readonly CliTableOwner[] = [{ name: 'OWNED', file: OWNER }];
const WORDS: ReadonlySet<string> = new Set([
  'seller',
  'status',
  'start',
  'ask',
  'buyer',
  'config',
]);
const REASON =
  'A display label that happens to equal a command word, not a command.';

function issuesFor(
  source: string,
  reviewed: readonly CliLiteralSite[] = [],
): string[] {
  return literalWordIssues(new Map([[FILE, source]]), WORDS, OWNERS, reviewed);
}

void test('a command word compared with a literal is reported at its line', () => {
  const issues = issuesFor("const x = 1;\nif (args[0] === 'status') run();\n");
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /^apps\/node\/src\/example\.ts:2: .*'status'/);
});

void test('an alias of an argument compared with a literal is reported', () => {
  const issues = issuesFor(
    "const mode = args[0];\nif (mode === 'ask') run();\n",
  );
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /:2: .*'ask'/);
});

void test('a cast argument compared with a literal is reported', () => {
  assert.equal(
    issuesFor("if ((args[0] as string) === 'status') run();\n").length,
    1,
  );
});

void test('a callback that compares its parameter with a literal is reported', () => {
  assert.equal(issuesFor("args.some((name) => name === 'start');\n").length, 1);
});

void test('a switch case with a command word is reported', () => {
  const issues = issuesFor(
    "switch (head) {\n  case 'status':\n    break;\n}\n",
  );
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /:2: .*'status'/);
});

void test('a literal passed to includes, indexOf, lastIndexOf or has is reported', () => {
  const issues = issuesFor(
    "args.includes('status');\nargs.indexOf('start');\nargs.lastIndexOf('seller');\nknown.has('buyer');\n",
  );
  assert.equal(issues.length, 4);
});

void test('a word held in a constant outside an owner table is reported', () => {
  const issues = issuesFor("const WORD = 'status' as const;\n");
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /'status'/);
});

void test('an object that reuses an owner table name in another file is reported', () => {
  const issues = issuesFor("const OWNED = { SELLER: 'buyer' } as const;\n");
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /'buyer'/);
});

void test('words held in an array constant are reported', () => {
  assert.equal(issuesFor("const ORDER = ['seller', 'start'];\n").length, 2);
});

void test('a table member, a non-word literal and a word passed to a call pass', () => {
  assert.deepEqual(
    issuesFor(
      "if (args[0] === OWNED.SELLER) run();\nif (mode === 'json') run();\nconst label = flag ? 'free' : 'paid';\nlog('status');\n",
    ),
    [],
  );
});

void test('an owner table passes in its own file, but a comparison in that file is still reported', () => {
  const issues = literalWordIssues(
    new Map([
      [
        OWNER,
        "export const OWNED = { SELLER: 'seller' } as const;\nif (args[0] === 'seller') run();\n",
      ],
    ]),
    WORDS,
    OWNERS,
    [],
  );
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /^apps\/node\/src\/owner\.ts:2: /);
});

void test('a reviewed site suppresses exactly the occurrences it lists', () => {
  assert.deepEqual(
    issuesFor("const WORD = 'status';\n", [
      {
        path: FILE,
        value: 'status',
        holder: 'WORD',
        lines: ["const WORD = 'status';"],
        reason: REASON,
      },
    ]),
    [],
  );
});

void test('a reviewed site whose count differs from the occurrences is reported', () => {
  const issues = issuesFor("const WORD = 'status';\n", [
    {
      path: FILE,
      value: 'status',
      holder: 'WORD',
      lines: ["const WORD = 'status';", "const WORD = 'status';"],
      reason: REASON,
    },
  ]);
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /reviewed 2 .*found 1/);
});

void test('a reviewed site with no occurrence is stale', () => {
  const issues = issuesFor('const x = 1;\n', [
    {
      path: FILE,
      value: 'status',
      holder: 'WORD',
      lines: ["const WORD = 'status';"],
      reason: REASON,
    },
  ]);
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /stale/);
});

void test('a reviewed site needs a reason that says why, and does not suppress without one', () => {
  const issues = issuesFor("const WORD = 'status';\n", [
    {
      path: FILE,
      value: 'status',
      holder: 'WORD',
      lines: ["const WORD = 'status';"],
      reason: 'tbd',
    },
  ]);
  assert.ok(issues.some((issue) => /reason/.test(issue)));
  assert.ok(issues.some((issue) => /'status'/.test(issue)));
});

void test('an owner table must be an exported constant of its owner file', () => {
  const declared = new Map([
    [OWNER, "export const OWNED = { SELLER: 'seller' } as const;\n"],
  ]);
  assert.deepEqual(wordOwnerIssues(OWNERS, declared), []);
  const hidden = new Map([
    [OWNER, "const OWNED = { SELLER: 'seller' } as const;\n"],
  ]);
  assert.match(wordOwnerIssues(OWNERS, hidden).join('\n'), /export/);
  assert.match(wordOwnerIssues(OWNERS, new Map()).join('\n'), /does not exist/);
});

void test('the checked-in command and argument tables are exported from the files that own them', async () => {
  assert.deepEqual(
    wordOwnerIssues(
      CLI_WORD_OWNERS,
      await cliOwnerSources(ROOT, CLI_WORD_OWNERS),
    ),
    [],
  );
});

void test('the checked-in CLI sources hold no command or argument word outside their owner tables', async () => {
  assert.deepEqual(
    literalWordIssues(
      await cliSourceFiles(ROOT),
      cliWords(),
      CLI_WORD_OWNERS,
      CLI_LITERAL_SITES,
    ),
    [],
  );
});

void test('an argument value that is a command word is reported', () => {
  const tables: readonly CliArgumentTable[] = [
    {
      name: 'HIDDEN',
      file: FILE,
      values: { STATUS: 'status' },
      reason: REASON,
    },
  ];
  const issues = argumentTableIssues(tables, new Set(['status', 'start']));
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /^HIDDEN: 'status' is a command word/);
});

void test('an argument may share a word only with a command it names and that exists', () => {
  const table = (alsoCommands: readonly string[]): CliArgumentTable => ({
    name: 'MODES',
    file: FILE,
    values: { STOP: 'stop' },
    alsoCommands,
    reason: REASON,
  });
  const words = new Set(['stop']);
  assert.deepEqual(argumentTableIssues([table(['stop'])], words), []);
  assert.equal(argumentTableIssues([table([])], words).length, 1);
  assert.match(
    argumentTableIssues([table(['stop'])], new Set()).join(),
    /^MODES: 'stop' is not a command word/,
  );
  assert.match(
    argumentTableIssues(
      [{ ...table(['stop', 'start']), values: { STOP: 'stop' } }],
      new Set(['stop', 'start']),
    ).join(),
    /^MODES: 'start' is not one of its values/,
  );
});

void test('argument values that are not command words pass, and numbers are ignored', () => {
  const tables: readonly CliArgumentTable[] = [
    {
      name: 'FLAGS',
      file: FILE,
      values: { JSON: '--json', LIMIT: 3 },
      reason: REASON,
    },
  ];
  assert.deepEqual(argumentTableIssues(tables, new Set(['status'])), []);
});

void test('an argument table needs a reason that says why it is not a command', () => {
  const tables: readonly CliArgumentTable[] = [
    { name: 'FLAGS', file: FILE, values: { JSON: '--json' }, reason: 'tbd' },
  ];
  const issues = argumentTableIssues(tables, new Set());
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /^FLAGS: .*reason/);
});

void test('the argument tables never contain a command word of the derived list', () => {
  const words = new Set(cliCommandPaths().flatMap((path) => path.split(' ')));
  assert.deepEqual(argumentTableIssues(CLI_ARGUMENT_TABLES, words), []);
});

void test('a source file that does not parse is reported, not skipped', () => {
  const issues = issuesFor('const x = ;\n');
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /^apps\/node\/src\/example\.ts: .*parse/);
});

void test('a reviewed site listed twice is reported', () => {
  const issues = issuesFor("const WORD = 'status';\n", [
    {
      path: FILE,
      value: 'status',
      holder: 'WORD',
      lines: ["const WORD = 'status';"],
      reason: REASON,
    },
    {
      path: FILE,
      value: 'status',
      holder: 'WORD',
      lines: ["const WORD = 'status';"],
      reason: REASON,
    },
  ]);
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /listed more than once/);
});

void test('cliSourceFiles refuses a subdirectory, a symbolic link or another code file in the source directory', async () => {
  const cases: readonly [
    string,
    (source: string, root: string) => Promise<void>,
    RegExp,
  ][] = [
    [
      'nested',
      async (source) => {
        await mkdir(join(source, 'nested'), { recursive: true });
      },
      /nested/,
    ],
    [
      'linked',
      async (source, root) => {
        await writeFile(join(root, 'outside.ts'), 'export {};\n');
        await symlink(join(root, 'outside.ts'), join(source, 'linked.ts'));
      },
      /linked\.ts/,
    ],
    [
      'module',
      async (source) => {
        await writeFile(join(source, 'example.mts'), 'export {};\n');
      },
      /example\.mts/,
    ],
  ];
  for (const [name, setup, pattern] of cases) {
    const root = await mkdtemp(join(tmpdir(), `gyblos-cli-literal-${name}-`));
    try {
      const source = join(root, 'apps', 'node', 'src');
      await mkdir(source, { recursive: true });
      await setup(source, root);
      await assert.rejects(cliSourceFiles(root), pattern);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

void test('cliSourceFiles refuses a source path whose parent directory is a symbolic link', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-cli-literal-parent-'));
  try {
    const outside = join(root, 'outside');
    await mkdir(join(outside, 'node', 'src'), { recursive: true });
    await writeFile(join(outside, 'node', 'src', 'example.ts'), 'export {};\n');
    await symlink(outside, join(root, 'apps'));
    await assert.rejects(cliSourceFiles(root), /real directory/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

void test('cliSourceFiles reads the CLI TypeScript sources and skips tests and other files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-cli-literal-'));
  try {
    const source = join(root, 'apps', 'node', 'src');
    await mkdir(source, { recursive: true });
    await writeFile(join(source, 'example.ts'), 'export {};\n');
    await writeFile(join(source, 'example.test.ts'), 'export {};\n');
    await writeFile(join(source, 'notes.md'), 'notes\n');
    const found = await cliSourceFiles(root);
    assert.deepEqual([...found.keys()], ['apps/node/src/example.ts']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

void test('cliSourceFiles refuses a source directory that is a symbolic link', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-cli-literal-link-'));
  try {
    const outside = join(root, 'outside');
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, 'example.ts'), 'export {};\n');
    await mkdir(join(root, 'apps', 'node'), { recursive: true });
    await symlink(outside, join(root, 'apps', 'node', 'src'));
    await assert.rejects(cliSourceFiles(root), /real directory/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
