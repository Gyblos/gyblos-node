import assert from 'node:assert/strict';
import test from 'node:test';

import { literalWordIssues } from './cli-literal-words';

const FILE = 'apps/node/src/example.ts';
const WORDS: ReadonlySet<string> = new Set(['seller', 'status']);
const MATCHED = 'promote';

function matchedCount(source: string): number {
  const issues = literalWordIssues(new Map([[FILE, source]]), WORDS, [], []);
  return issues.filter((issue) => issue.includes(`'${MATCHED}'`)).length;
}

void test('an argument chosen by a conditional expression is still argv', () => {
  assert.equal(
    matchedCount(
      `const cmd = flag ? args[0] : undefined;\nif (cmd === '${MATCHED}') run();\n`,
    ),
    1,
  );
});

void test('an argument chosen with a nullish fallback is still argv', () => {
  assert.equal(
    matchedCount(
      `const cmd = args[0] ?? '';\nif (cmd === '${MATCHED}') run();\n`,
    ),
    1,
  );
});

void test('a copy of argv made with a spread is still argv', () => {
  assert.equal(
    matchedCount(
      `const list = [...args];\nif (list.includes('${MATCHED}')) run();\n`,
    ),
    1,
  );
});

void test('an argument taken with shift is still argv', () => {
  assert.equal(
    matchedCount(
      `const cmd = args.shift();\nif (cmd === '${MATCHED}') run();\n`,
    ),
    1,
  );
});

void test('an argument normalized with toLowerCase is still argv', () => {
  assert.equal(
    matchedCount(
      `const cmd = args[0].toLowerCase();\nif (cmd === '${MATCHED}') run();\n`,
    ),
    1,
  );
});

void test('the loop variable of a for...of over argv is still argv', () => {
  assert.equal(
    matchedCount(`for (const arg of args) if (arg === '${MATCHED}') run();\n`),
    1,
  );
});

void test('every word of an argument array is reported, not only the first', () => {
  const issues = literalWordIssues(
    new Map([[FILE, "run('gyblos', ['--quiet', 'seller', 'status']);\n"]]),
    WORDS,
    [],
    [],
  );
  assert.equal(issues.length, 2);
});
