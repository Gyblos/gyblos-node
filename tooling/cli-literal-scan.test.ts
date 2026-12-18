import assert from 'node:assert/strict';
import test from 'node:test';

import { literalWordIssues, type CliLiteralSite } from './cli-literal-words';

const FILE = 'apps/node/src/example.ts';
const OWNER = 'apps/node/src/owner.ts';
const OWNERS = [{ name: 'OWNED', file: OWNER }];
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

void test('a reviewed site for a declaration does not absorb a comparison of the same word', () => {
  const issues = issuesFor("if (args[0] === 'status') run();\n", [
    {
      path: FILE,
      value: 'status',
      holder: 'WORD',
      lines: ["const WORD = 'status';"],
      reason: REASON,
    },
  ]);
  assert.ok(issues.some((issue) => /is stale/.test(issue)));
  assert.ok(issues.some((issue) => /:1: .*'status'/.test(issue)));
});

void test('an angle-bracket cast of an argument or of a literal is still compared', () => {
  assert.equal(
    issuesFor("if ((<string>args[0]) === 'promote') run();\n").length,
    1,
  );
  assert.equal(
    issuesFor("if (rest[0] === <string>'promote') run();\n").length,
    1,
  );
});

void test('a nested constant that reuses an owner table name is reported', () => {
  const issues = literalWordIssues(
    new Map([
      [
        OWNER,
        "export const OWNED = {};\nfunction build() {\n  const OWNED = { SELLER: 'seller' };\n  return OWNED;\n}\n",
      ],
    ]),
    WORDS,
    OWNERS,
    [],
  );
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /^apps\/node\/src\/owner\.ts:3: /);
});

void test('a word held in a destructuring default outside an owner is reported', () => {
  assert.equal(issuesFor("const { mode = 'status' } = options;\n").length, 1);
});

void test('a literal compared with a command-line argument is reported even when it is not a known word', () => {
  const issues = issuesFor("if (rest[0] === 'promote') run();\n");
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /:1: .*'promote'/);
});

void test('an argument alias, a destructured head and a slice compared with a literal are reported', () => {
  const issues = issuesFor(
    "const [head] = args;\nconst tail = args.slice(1);\nif (head === 'promote') run();\nif (tail[0] === 'retire') run();\n",
  );
  assert.equal(issues.length, 2);
});

void test('a switch on a command-line argument with a literal case is reported', () => {
  assert.equal(
    issuesFor("switch (args[0]) {\n  case 'promote':\n    break;\n}\n").length,
    1,
  );
});

void test('a literal passed to a method of a command-line argument is reported', () => {
  assert.equal(
    issuesFor("if (args[0].startsWith('promo')) run();\n").length,
    1,
  );
});

void test('a callback parameter that is compared with a literal is reported', () => {
  assert.equal(
    issuesFor("args.some((name) => name === 'promote');\n").length,
    1,
  );
});

void test('a literal key of Object.hasOwn is checked like a lookup', () => {
  assert.equal(issuesFor("Object.hasOwn(commands, 'status');\n").length, 1);
});

void test('a word held in a conditional, an assignment or a default parameter outside an owner is reported', () => {
  const issues = issuesFor(
    "const label = flag ? 'status' : 'free';\nlet mode;\nmode = 'start';\nfunction run(choice = 'buyer') {\n  return choice;\n}\n",
  );
  assert.equal(issues.length, 3);
});

void test('a word in an inline set or array that is only used for lookups is reported', () => {
  assert.equal(
    issuesFor(
      "new Set(['status']).has(cmd);\n['start', 'ask'].includes(cmd);\n",
    ).length,
    3,
  );
});

void test('a command-line argument array that starts with a command word is reported', () => {
  const issues = issuesFor(
    "system.run('gyblos', ['seller', 'service', SERVICE_COMMANDS.RESTART], env);\n",
  );
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /:1: .*'seller'/);
});
