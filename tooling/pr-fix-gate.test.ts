import assert from 'node:assert/strict';
import test from 'node:test';

import { FIX_GATE_RULE, fixGateRun } from './pr-fix-gate';

const PAYMENT = 'A\tpackages/payments-upto/src/client.ts';
const PAYMENT_DELETED = 'D\tpackages/payments-upto/src/server.ts';
const PAYMENT_TEST = 'A\tpackages/payments-upto/test/client.test.ts';
const PROPERTY_TEST = 'M\ttests/batch-pool-invariants.test.ts';
const BUYER = 'M\tpackages/buyer/src/selection.ts';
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
    'fix-gate: pass — fix PR: 1 payment source file changed, 1 test file changed.',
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
    PR_FILES: `${PAYMENT}\n${PAYMENT_DELETED}`,
  });
  assert.equal(result.exitCode, 1);
  assert.equal(result.lines.length, 3);
  assert.ok((result.lines[0] ?? '').includes(FIX_GATE_RULE));
  assert.ok((result.lines[0] ?? '').includes('tests/'));
  assert.ok((result.lines[0] ?? '').includes("a package's `test/` directory"));
  assert.ok(
    (result.lines[1] ?? '').includes('packages/payments-upto/src/client.ts'),
  );
  assert.ok(
    (result.lines[1] ?? '').includes('packages/payments-upto/src/server.ts'),
  );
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
    'fix-gate: pass — not a fix: 1 changed file.',
  ]);
});

void test('fix gate: a fix PR outside payment code passes', () => {
  const result = fixGateRun({
    ...FIX_CONTEXT,
    PR_FILES: `${BUYER}\nM\ttests/buyer-selection.test.ts`,
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.lines, [
    'fix-gate: pass — fix PR: 0 payment source files changed, 1 test file changed.',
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
    fixGateRun({ ...context, PR_BODY: '   ## Fix\n\nSettles the residual.' })
      .exitCode,
    1,
  );
  assert.equal(
    fixGateRun({ ...context, PR_BODY: '\t## Fix\n\nSettles the residual.' })
      .exitCode,
    0,
  );
  assert.equal(
    fixGateRun({ ...context, PR_BODY: '    ## Fix\n\nSettles the residual.' })
      .exitCode,
    0,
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

void test('fix gate: only a test file that this PR adds or changes counts', () => {
  const deleted = fixGateRun({
    ...FIX_CONTEXT,
    PR_FILES: `${PAYMENT}\nD\ttests/batch-pool-invariants.test.ts`,
  });
  assert.equal(deleted.exitCode, 1);
  const prose = fixGateRun({
    ...FIX_CONTEXT,
    PR_FILES: `${PAYMENT}\nM\ttests/README.md`,
  });
  assert.equal(prose.exitCode, 1);
  const noStatus = fixGateRun({
    ...FIX_CONTEXT,
    PR_FILES: `${PAYMENT.split('\t')[1] ?? ''}\ntests/batch-pool-invariants.test.ts`,
  });
  assert.equal(noStatus.exitCode, 1);
  assert.match(
    noStatus.lines[0] ?? '',
    /pass the output of `git diff --name-status`/,
  );
  const renamed = fixGateRun({
    ...FIX_CONTEXT,
    PR_FILES: `${PAYMENT}\nD\ttests/old-name.test.ts\nA\ttests/batch-pool-invariants.test.ts`,
  });
  assert.equal(renamed.exitCode, 0);
  const detected = fixGateRun({
    ...FIX_CONTEXT,
    PR_FILES: `${PAYMENT}\nR100\ttests/old-name.test.ts\ttests/batch-pool-invariants.test.ts`,
  });
  assert.equal(detected.exitCode, 0);
  const fixture = fixGateRun({
    ...FIX_CONTEXT,
    PR_FILES: `${PAYMENT}\nA\ttests/fixtures/chain/session.json`,
  });
  assert.equal(fixture.exitCode, 1);
  const contract = fixGateRun({
    ...FIX_CONTEXT,
    PR_FILES: `${PAYMENT}\nM\ttests/support/payment-contract-client.ts`,
  });
  assert.equal(contract.exitCode, 0);
});

void test('fix gate: a non-ASCII payment source counts as payment code', () => {
  const result = fixGateRun({
    ...FIX_CONTEXT,
    PR_FILES: 'A\tpackages/payments-upto/src/café.ts',
  });
  assert.equal(result.exitCode, 1);
  const tested = fixGateRun({
    ...FIX_CONTEXT,
    PR_FILES: 'A\tpackages/payments-upto/src/café.ts\nA\ttests/café.test.ts',
  });
  assert.equal(tested.exitCode, 0);
});

void test('fix gate: the x402 channel package counts as payment code', () => {
  const result = fixGateRun({
    ...FIX_CONTEXT,
    PR_FILES: 'M\tpackages/x402-upto-metered/src/history.ts',
  });
  assert.equal(result.exitCode, 1);
  const tested = fixGateRun({
    ...FIX_CONTEXT,
    PR_FILES:
      'M\tpackages/x402-upto-metered/src/history.ts\nM\tpackages/x402-upto-metered/test/errors.test.ts',
  });
  assert.equal(tested.exitCode, 0);
});

void test('fix gate: a release PR into main is exempt', () => {
  const result = fixGateRun({
    ...FIX_CONTEXT,
    PR_BASE: 'main',
    PR_FILES: PAYMENT,
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.lines, [
    'fix-gate: not run for a release PR into main.',
  ]);
});

void test('fix gate: without pull request context it reports not run and never fails', () => {
  const local = fixGateRun({});
  assert.equal(local.exitCode, 0);
  assert.match(local.lines[0] ?? '', /^fix-gate: not run — /);
  assert.match(local.lines[0] ?? '', /PR_TITLE, PR_BODY, PR_BASE, PR_FILES/);
  const partial = fixGateRun({ PR_TITLE: 'fix: x', PR_BODY: '' });
  assert.equal(partial.exitCode, 0);
  assert.match(partial.lines[0] ?? '', /\(PR_BASE, PR_FILES unset\)/);
});

void test('fix gate: inside actions missing context fails instead of skipping', () => {
  const result = fixGateRun({ GITHUB_ACTIONS: 'true', PR_TITLE: 'fix: x' });
  assert.equal(result.exitCode, 1);
  assert.match(result.lines[0] ?? '', /cannot evaluate/);
  assert.match(result.lines[0] ?? '', /PR_BODY, PR_BASE, PR_FILES/);
  const empty = fixGateRun({
    ...FIX_CONTEXT,
    GITHUB_ACTIONS: 'true',
    PR_FILES: '',
  });
  assert.equal(empty.exitCode, 1);
  assert.match(empty.lines[0] ?? '', /PR_FILES is empty in Actions/);
});
