import assert from 'node:assert/strict';
import test from 'node:test';

import { literalWordIssues } from './cli-literal-words';

const FILE = 'apps/node/src/example.ts';
const WORDS: ReadonlySet<string> = new Set(['seller']);

function issuesFor(source: string): string[] {
  return literalWordIssues(new Map([[FILE, source]]), WORDS, [], []);
}

void test('an argv value compared with a word held in a same-file constant is reported', () => {
  const source =
    "const [command] = process.argv.slice(2);\nconst MIGRATE = 'migrate';\nexport const isMigrate = command === MIGRATE;\n";
  assert.equal(issuesFor(source).length, 1);
});

void test('an argv value switched against a word held in a same-file constant is reported', () => {
  const source =
    "const [command] = process.argv.slice(2);\nconst MIGRATE = 'migrate';\nswitch (command) {\n  case MIGRATE:\n    break;\n}\n";
  assert.equal(issuesFor(source).length, 1);
});

void test('a same-file constant holding a word that never meets an argument passes', () => {
  const source =
    "const [command] = process.argv.slice(2);\nconst MIGRATE = 'migrate';\nexport const label = MIGRATE;\nexport const first = command;\n";
  assert.deepEqual(issuesFor(source), []);
});

void test('an argv value compared with a word of the table that owns it, in the same file, is not reported', () => {
  const source =
    "const [command] = process.argv.slice(2);\nexport const ROUTES = { run: 'seller' };\nexport const isRun = command === ROUTES.run;\n";
  const owners = [{ name: 'ROUTES', file: FILE }];
  assert.deepEqual(
    literalWordIssues(new Map([[FILE, source]]), WORDS, owners, []),
    [],
  );
});

void test('an argv value compared with a word held as a property of a same-file object is reported', () => {
  const source =
    "const [command] = process.argv.slice(2);\nconst ROUTES = { run: 'migrate' };\nexport const isMigrate = command === ROUTES.run;\n";
  assert.equal(issuesFor(source).length, 1);
});

void test('an argv value compared with a word held under a string key of a same-file object is reported', () => {
  const source =
    "const [command] = process.argv.slice(2);\nconst ROUTES = { run: 'migrate' };\nexport const isMigrate = command === ROUTES['run'];\n";
  assert.equal(issuesFor(source).length, 1);
});

void test('an argv value switched against a property of a same-file object is reported', () => {
  const source =
    "const [command] = process.argv.slice(2);\nconst ROUTES = { run: 'migrate' };\nswitch (command) {\n  case ROUTES.run:\n    break;\n}\n";
  assert.equal(issuesFor(source).length, 1);
});
