import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { promisify } from 'node:util';

import { REVIEW_VALUES, REVIEWER_IDS } from './constants';
import { buildBaselinePlan, buildPullRequestPlan } from './plan';

const FILES = [
  'packages/core/src/a.ts',
  'packages/payments-upto/src/session.ts',
];

void test('release review runs security reviewers without architecture or behavior passes', () => {
  const plan = buildPullRequestPlan(
    FILES,
    FILES,
    REVIEW_VALUES.HEAD,
    REVIEW_VALUES.BASE,
  );
  const reviewers = new Set(plan.tasks.map((task) => task.reviewer));
  assert.ok(reviewers.has(REVIEWER_IDS.SECURITY));
  assert.ok(reviewers.has(REVIEWER_IDS.PAYMENTS));
  assert.equal(reviewers.has(REVIEWER_IDS.ARCHITECTURE), false);
  assert.equal(reviewers.has(REVIEWER_IDS.BEHAVIOR), false);
});

void test('full baseline keeps architecture and behavior reviewers', () => {
  const plan = buildBaselinePlan(FILES, REVIEW_VALUES.HEAD);
  const reviewers = new Set(plan.tasks.map((task) => task.reviewer));
  assert.ok(reviewers.has(REVIEWER_IDS.ARCHITECTURE));
  assert.ok(reviewers.has(REVIEWER_IDS.BEHAVIOR));
});

void test('baseline restricted to one unit plans only that unit', () => {
  const plan = buildBaselinePlan(FILES, REVIEW_VALUES.HEAD, 'package-core');
  assert.deepEqual(
    plan.units.map((unit) => unit.id),
    ['package-core'],
  );
  assert.ok(plan.tasks.length > 0);
  assert.ok(plan.tasks.every((task) => task.unit.id === 'package-core'));
});

void test('baseline rejects an unknown unit instead of reviewing everything', () => {
  assert.throws(
    () => buildBaselinePlan(FILES, REVIEW_VALUES.HEAD, 'package-missing'),
    /Unknown review unit: package-missing/,
  );
});

void test('pull-request mode rejects a unit option', async () => {
  await assert.rejects(
    promisify(execFile)(process.execPath, [
      '--import',
      'tsx',
      'tooling/security-review/cli.ts',
      'plan',
      'pr',
      '--base-ref',
      'HEAD',
      '--unit',
      'package-core',
    ]),
    /--unit applies only to baseline mode\./,
  );
});

void test('release review caps each run at 40 Pi calls', async () => {
  const content = await readFile(
    '.github/workflows/ai-security-review.yml',
    'utf8',
  );
  assert.match(content, /--output "\$RUNNER_TEMP\/ai-review" --max-calls 40\n/);
});

void test('manual baseline accepts one unit and defaults to 40 calls', async () => {
  const content = await readFile(
    '.github/workflows/ai-security-baseline.yml',
    'utf8',
  );
  assert.match(content, /\n {6}unit:\n {8}description: /);
  assert.match(content, /max_calls:\n(?: {8}.+\n)*? {8}default: '40'\n/);
  assert.match(content, /REVIEW_UNIT: \$\{\{ inputs\.unit \}\}/);
  assert.match(content, /\$\{REVIEW_UNIT:\+--unit "\$REVIEW_UNIT"\}/);
});
