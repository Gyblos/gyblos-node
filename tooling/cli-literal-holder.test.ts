import assert from 'node:assert/strict';
import test from 'node:test';

import { literalWordIssues, type CliLiteralSite } from './cli-literal-words';

const FILE = 'apps/node/src/example.ts';
const OWNERS = [{ name: 'OWNED', file: 'apps/node/src/owner.ts' }];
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

void test('a word held in a destructured object literal is reported', () => {
  const issues = issuesFor(
    "const { cmd } = { cmd: 'status' };\nif (args[0] === cmd) run();\n",
  );
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /:1: .*'status'.*'cmd'/);
});

void test('a word assigned to an element of an object is reported', () => {
  const issues = issuesFor("routes['x'] = 'status';\n");
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /held in 'routes\[\]'/);
});

void test('every word of a command-line argument array passed to a call is reported, not only the first', () => {
  assert.equal(
    issuesFor("spawn(process.execPath, [entry, 'seller', 'start']);\n").length,
    2,
  );
});

void test('a word looked up with get or by a literal element key is reported', () => {
  assert.equal(issuesFor("handlers.get('status');\n").length, 1);
  assert.equal(issuesFor("table['status'];\n").length, 1);
});

void test('a word in an inline list iterated with for...of or used with a method is reported', () => {
  assert.equal(
    issuesFor("for (const c of ['status', 'start']) run(c);\n").length,
    2,
  );
  assert.equal(issuesFor("['buyer'].forEach((c) => run(c));\n").length, 1);
});

void test('a named list of literals used as the lookup set of an argument is reported', () => {
  const issues = issuesFor(
    "const KNOWN = ['promote'];\nif (KNOWN.includes(args[0])) run();\n",
  );
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /'promote'/);
});

void test('a reviewed site binds the kind of occurrence, so a lookup cannot reuse a comparison site', () => {
  const issues = issuesFor("if (args[0] === 'promote') run();\n", [
    {
      path: FILE,
      value: 'promote',
      holder: 'lookup',
      lines: ["if (args[0] === 'promote') run();"],
      reason: REASON,
    },
  ]);
  assert.ok(issues.some((issue) => /is stale/.test(issue)));
  assert.ok(issues.some((issue) => /:1: .*'promote'/.test(issue)));
});

void test('a reviewed site of the same kind suppresses exactly that occurrence', () => {
  assert.deepEqual(
    issuesFor("if (args[0] === 'promote') run();\n", [
      {
        path: FILE,
        value: 'promote',
        holder: 'comparison',
        lines: ["if (args[0] === 'promote') run();"],
        reason: REASON,
      },
    ]),
    [],
  );
});
