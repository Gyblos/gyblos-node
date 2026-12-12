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
