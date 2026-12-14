import assert from 'node:assert/strict';
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  parseWarningBudget,
  readWarningBudget,
  renderWarningBudget,
  totalWarnings,
  warningProblems,
  writeWarningBudget,
} from './warnings';

void test('warnings equal to the budget pass', () => {
  assert.deepEqual(warningProblems(62, 62), []);
});

void test('one warning over the budget fails', () => {
  const problems = warningProblems(63, 62);
  assert.equal(problems.length, 1);
  assert.equal(problems[0], '63 lint warnings exceed the budget of 62.');
});

void test('a lower warning count passes', () => {
  assert.deepEqual(warningProblems(61, 62), []);
});

void test('totals add every result', () => {
  assert.deepEqual(
    totalWarnings([
      { warningCount: 3, errorCount: 1 },
      { warningCount: 4, errorCount: 0 },
    ]),
    { warnings: 7, errors: 1 },
  );
  assert.deepEqual(totalWarnings([]), { warnings: 0, errors: 0 });
});

void test('the budget is one non-negative integer', () => {
  assert.equal(parseWarningBudget('{"warnings": 62}'), 62);
  for (const text of [
    '[]',
    '{}',
    '{"warnings": -1}',
    '{"warnings": 1.5}',
    '{"warnings": "62"}',
    '{"warnings": null}',
    'not json',
  ])
    assert.throws(() => parseWarningBudget(text), Error, text);
});

void test('report mode rewrites the budget file', async () => {
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), 'gyblos-warning-budget-')),
  );
  try {
    const path = join(root, 'lint-warning-budget.json');
    writeFileSync(path, renderWarningBudget(70));
    assert.equal(await readWarningBudget(path), 70);
    await writeWarningBudget(path, 62);
    assert.equal(await readWarningBudget(path), 62);
    assert.equal(readFileSync(path, 'utf8'), '{\n  "warnings": 62\n}\n');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test(
  'a budget file behind a symlink is rejected',
  { skip: process.platform === 'win32' },
  async () => {
    const root = realpathSync(
      mkdtempSync(join(tmpdir(), 'gyblos-warning-link-')),
    );
    try {
      const target = join(root, 'real.json');
      writeFileSync(target, renderWarningBudget(62));
      const link = join(root, 'lint-warning-budget.json');
      symlinkSync(target, link);
      await assert.rejects(readWarningBudget(link), Error);
      await assert.rejects(writeWarningBudget(link, 1), Error);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
