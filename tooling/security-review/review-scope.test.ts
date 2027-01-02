import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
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

void test('budgeted runs spend calls on security reviewers before other passes', () => {
  for (const plan of [
    buildBaselinePlan(FILES, REVIEW_VALUES.HEAD),
    buildPullRequestPlan(FILES, FILES, REVIEW_VALUES.HEAD, REVIEW_VALUES.BASE),
  ]) {
    const reviewers = plan.tasks.map((task) => task.reviewer);
    const lastSecurity = reviewers.lastIndexOf(REVIEWER_IDS.SECURITY);
    assert.ok(lastSecurity >= 0);
    assert.ok(
      reviewers
        .slice(0, lastSecurity + 1)
        .every((reviewer) => reviewer === REVIEWER_IDS.SECURITY),
    );
  }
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

void test('pull-request mode rejects a unit option before reading Git', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-review-unit-'));
  try {
    await assert.rejects(
      promisify(execFile)(
        process.execPath,
        [
          '--import',
          'tsx',
          resolve('tooling/security-review/cli.ts'),
          'plan',
          'pr',
          '--base-ref',
          'HEAD',
          '--unit',
          'package-core',
        ],
        { env: { ...process.env, SECURITY_REVIEW_ROOT: root } },
      ),
      /--unit applies only to baseline mode\./,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

void test('release review caps the Pi calls of each run', async () => {
  const content = await readFile(
    '.github/workflows/ai-security-review.yml',
    'utf8',
  );
  const cap = /--output "\$RUNNER_TEMP\/ai-review" --max-calls (\d+)\n/.exec(
    content,
  )?.[1];
  assert.ok(Number(cap) > 0 && Number(cap) <= 100, String(cap));
});

void test('manual baseline accepts one unit and defaults to a bounded number of calls', async () => {
  const content = await readFile(
    '.github/workflows/ai-security-baseline.yml',
    'utf8',
  );
  assert.match(content, /\n {6}unit:\n {8}description: /);
  const calls = /max_calls:\n(?: {8}.+\n)*? {8}default: '(\d+)'\n/.exec(
    content,
  )?.[1];
  assert.ok(Number(calls) > 0 && Number(calls) <= 100, String(calls));
  assert.match(content, /REVIEW_UNIT: \$\{\{ inputs\.unit \}\}/);
  assert.match(content, /\$\{REVIEW_UNIT:\+--unit "\$REVIEW_UNIT"\}/);
});
