import assert from 'node:assert/strict';
import test from 'node:test';

import { runsCommand, usesHelper } from './cli-e2e-calls';
import {
  CLI_E2E_EXCEPTION_KINDS,
  cliE2eCoverageIssues,
  type CliE2eCoverage,
} from './cli-e2e-coverage';

const CASE = 'tests/lab/cli-e2e-example.test.ts';
const SUPPORT = 'tests/support/cli-e2e-example.ts';
const WORDS = ['seller', 'start'];
const NONE: ReadonlySet<string> = new Set();
const CALL = "await cli(['seller', 'start']);";
const IMPORT = "import test from 'node:test';\n";
const HELPER_IMPORT = "import { run } from '../support/cli-e2e-example';\n";

void test('a call outside any test body does not run a case', () => {
  assert.equal(runsCommand(CASE, `${IMPORT}${CALL}\n`, WORDS, NONE), false);
});

void test('a call in a plain function of a case file does not run a case by itself', () => {
  const content = `${IMPORT}async function go() {\n  ${CALL}\n}\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});

void test('a call inside a test body runs the case', () => {
  const content = `${IMPORT}test('start', async () => {\n  ${CALL}\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), true);
});

void test('a call inside a wrapper that is not a node:test test does not run a case', () => {
  const content = `${IMPORT}const nativeCase = (name, fn) => test(name, fn);\nnativeCase('seller start', async () => {\n  ${CALL}\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});

void test('a namespace test whose options constant skips it runs nothing', () => {
  const content = `import * as nt from 'node:test';\nconst GATED = { skip: true };\nnt.test('start', GATED, async () => {\n  ${CALL}\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});

void test('a namespace test with inline skip runs nothing, and one without options runs the case', () => {
  const inline = `import * as nt from 'node:test';\nnt.test('start', { skip: true }, async () => {\n  ${CALL}\n});\n`;
  assert.equal(runsCommand(CASE, inline, WORDS, NONE), false);
  const plain = `import * as nt from 'node:test';\nnt.test('start', async () => {\n  ${CALL}\n});\n`;
  assert.equal(runsCommand(CASE, plain, WORDS, NONE), true);
});

void test('a support helper called only inside a skipped test is not used by a running case', () => {
  const content = `${IMPORT}${HELPER_IMPORT}test('start', { skip: true }, async () => {\n  await run();\n});\n`;
  assert.equal(usesHelper(CASE, content, 'cli-e2e-example'), false);
});

void test('a support helper called at the top level of a case file is not used', () => {
  const content = `${IMPORT}${HELPER_IMPORT}await run();\n`;
  assert.equal(usesHelper(CASE, content, 'cli-e2e-example'), false);
});

void test('a support helper called inside a running test is used', () => {
  const content = `${IMPORT}${HELPER_IMPORT}test('start', async () => {\n  await run();\n});\n`;
  assert.equal(usesHelper(CASE, content, 'cli-e2e-example'), true);
});

const PENDING: CliE2eCoverage = {
  tests: {},
  exceptions: {
    'seller start': {
      kind: CLI_E2E_EXCEPTION_KINDS.PENDING,
      reason: 'Needs the native transport, so it is gated in CI for now.',
    },
  },
};
const SUPPORT_SOURCE = `export async function run() {\n  ${CALL}\n}\n`;

void test('a pending command whose ungated case reaches it through a support helper must move to tests', () => {
  const files = new Map([
    [
      CASE,
      `${IMPORT}${HELPER_IMPORT}test('start', async () => {\n  await run();\n});\n`,
    ],
    [SUPPORT, SUPPORT_SOURCE],
  ]);
  const issues = cliE2eCoverageIssues(['seller start'], PENDING, files);
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /move it to tests/);
});

void test('a support helper that only a gated case calls does not cover a command', () => {
  const files = new Map([
    [
      CASE,
      `${IMPORT}${HELPER_IMPORT}test('start', { skip: true }, async () => {\n  await run();\n});\n`,
    ],
    [SUPPORT, SUPPORT_SOURCE],
  ]);
  const coverage: CliE2eCoverage = {
    tests: { 'seller start': [SUPPORT] },
    exceptions: {},
  };
  const issues = cliE2eCoverageIssues(['seller start'], coverage, files);
  assert.equal(issues.length, 1);
});

void test('a subcommand word that is not a literal does not cover the command group it extends', () => {
  const group = ['buyer channels', 'buyer channels close'];
  const files = new Map([
    [
      CASE,
      "import test from 'node:test';\nvoid test('list', async () => {\n  await buyer.run(['buyer', 'channels', id]);\n});\n",
    ],
  ]);
  const coverage: CliE2eCoverage = {
    tests: { 'buyer channels': [CASE], 'buyer channels close': [CASE] },
    exceptions: {},
  };
  const issues = cliE2eCoverageIssues(group, coverage, files);
  assert.equal(
    issues.filter((issue) => issue.startsWith('buyer channels:')).length,
    1,
  );
});

void test('a skip option that is undefined leaves the case running', () => {
  const content = `${IMPORT}test('start', { skip: undefined }, async () => {\n  ${CALL}\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), true);
});

void test('a case inside a describe whose options constant skips it runs nothing', () => {
  const content = `${IMPORT}import { describe } from 'node:test';\nconst GATED = { skip: true };\ndescribe('suite', GATED, () => {\n  test('start', async () => {\n    ${CALL}\n  });\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});

void test('a command called directly in a describe body, not in a test, does not run a case', () => {
  const content = `${IMPORT}import { describe } from 'node:test';\ndescribe('suite', () => {\n  ${CALL}\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});

void test('a test whose options come before the body and set skip runs nothing', () => {
  const content = `${IMPORT}test({ name: 'start', skip: true }, async () => {\n  ${CALL}\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});

void test('a test whose options come before the body and do not skip runs the case', () => {
  const content = `${IMPORT}test({ name: 'start' }, async () => {\n  ${CALL}\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), true);
});

void test('a describe whose options come before the body and set skip runs nothing', () => {
  const content = `${IMPORT}import { describe } from 'node:test';\ndescribe({ name: 'suite', skip: true }, () => {\n  test('start', async () => {\n    ${CALL}\n  });\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});

void test('a test whose first argument is an undeclared identifier is read as skipped, not as a title', () => {
  const content = `${IMPORT}test(OPTIONS, async () => {\n  ${CALL}\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});
