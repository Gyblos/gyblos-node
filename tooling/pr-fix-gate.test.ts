import assert from 'node:assert/strict';
import test from 'node:test';

import { FIX_GATE_RULE, fixGateRun } from './pr-fix-gate';

const PAYMENT = 'packages/payments-upto/src/client.ts';
const PAYMENT_SERVER = 'packages/payments-upto/src/server.ts';
const PAYMENT_TEST = 'packages/payments-upto/test/client.test.ts';
const PROPERTY_TEST = 'tests/batch-pool-invariants.test.ts';
const BUYER = 'packages/buyer/src/selection.ts';
const FIX_CONTEXT = {
  PR_TITLE: 'fix(payments): settle the residual',
  PR_BODY: 'Settles the residual.',
  PR_BASE: 'develop',
};

void test('fix gate: a fix PR that changes payment code and adds a test passes', () => {
  const property = fixGateRun({
    ...FIX_CONTEXT,
    PR_FILES: `${PAYMENT}\n${PROPERTY_TEST}`,
  });
  assert.equal(property.exitCode, 0);
  assert.deepEqual(property.lines, [
    'fix-test-gate: pass — fix PR: 1 payment source file changed, 1 test file changed.',
  ]);
  const standalone = fixGateRun({
    ...FIX_CONTEXT,
    PR_FILES: `${PAYMENT}\n${PAYMENT_TEST}`,
  });
  assert.equal(standalone.exitCode, 0);
});

void test('fix gate: a fix PR that changes payment code without a test fails naming the rule', () => {
  const result = fixGateRun({
    ...FIX_CONTEXT,
    PR_FILES: `${PAYMENT}\n${PAYMENT_SERVER}`,
  });
  assert.equal(result.exitCode, 1);
  assert.equal(result.lines.length, 3);
  assert.ok((result.lines[0] ?? '').includes(FIX_GATE_RULE));
  assert.ok((result.lines[0] ?? '').includes('tests/'));
  assert.ok((result.lines[0] ?? '').includes('packages/payments-*/test/'));
  assert.ok((result.lines[1] ?? '').includes(PAYMENT));
  assert.ok((result.lines[1] ?? '').includes(PAYMENT_SERVER));
  assert.ok(
    (result.lines[1] ?? '').includes('fix(payments): settle the residual'),
  );
  assert.match(result.lines[2] ?? '', /Add the regression test/);
});

void test('fix gate: a non-fix PR that changes payment code passes', () => {
  const result = fixGateRun({
    PR_TITLE: 'feat(payments): add a quote route',
    PR_BODY: 'Adds a quote route.',
    PR_BASE: 'develop',
    PR_FILES: PAYMENT,
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.lines, [
    'fix-test-gate: pass — not a fix: 1 changed file.',
  ]);
});

void test('fix gate: a fix PR outside payment code passes', () => {
  const result = fixGateRun({
    ...FIX_CONTEXT,
    PR_FILES: `${BUYER}\ntests/buyer-selection.test.ts`,
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.lines, [
    'fix-test-gate: pass — fix PR: 0 payment source files changed, 1 test file changed.',
  ]);
});

void test('fix gate: the body marks a fix only with an unfenced Fix heading', () => {
  const context = {
    PR_TITLE: 'Payments: settle the residual',
    PR_BASE: 'develop',
    PR_FILES: PAYMENT,
  };
  assert.equal(
    fixGateRun({ ...context, PR_BODY: '## Fix\n\nSettles the residual.' })
      .exitCode,
    1,
  );
  assert.equal(
    fixGateRun({ ...context, PR_BODY: '### Fixes\n\nSettles the residual.' })
      .exitCode,
    0,
  );
  assert.equal(
    fixGateRun({ ...context, PR_BODY: 'Example:\n\n```\n## Fix\n```\n' })
      .exitCode,
    0,
  );
});

void test('fix gate: a release PR into main is exempt', () => {
  const result = fixGateRun({
    ...FIX_CONTEXT,
    PR_BASE: 'main',
    PR_FILES: PAYMENT,
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.lines, [
    'fix-test-gate: not run for a release PR into main.',
  ]);
});

void test('fix gate: without pull request context it reports not run and never fails', () => {
  const local = fixGateRun({});
  assert.equal(local.exitCode, 0);
  assert.match(local.lines[0] ?? '', /^fix-test-gate: not run — /);
  assert.match(local.lines[0] ?? '', /PR_TITLE, PR_BODY, PR_FILES/);
  const partial = fixGateRun({ PR_TITLE: 'fix: x', PR_BODY: '' });
  assert.equal(partial.exitCode, 0);
  assert.match(partial.lines[0] ?? '', /\(PR_FILES unset\)/);
});

void test('fix gate: inside actions missing context fails instead of skipping', () => {
  const result = fixGateRun({ GITHUB_ACTIONS: 'true', PR_TITLE: 'fix: x' });
  assert.equal(result.exitCode, 1);
  assert.match(result.lines[0] ?? '', /cannot evaluate/);
  assert.match(result.lines[0] ?? '', /PR_BODY, PR_FILES/);
});
