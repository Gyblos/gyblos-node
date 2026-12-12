import assert from 'node:assert/strict';
import test from 'node:test';

import { runsCommand, usesHelper } from './cli-e2e-calls';
import {
  CLI_E2E_EXCEPTION_KINDS,
  cliE2eCoverageIssues,
} from './cli-e2e-coverage';

const PATH = 'tests/lab/cli-e2e-example.test.ts';
const WORDS = ['seller', 'init'];
const NONE: ReadonlySet<string> = new Set();
const CALL = "await cli(['seller', 'init']);";
const IMPORT = "import test from 'node:test';\n";

void test('a skip read from the test object with a string key runs nothing', () => {
  const content = `${IMPORT}const it = test['skip'];\nit('seller init', async () => { ${CALL} });\n`;
  assert.equal(runsCommand(PATH, content, WORDS, NONE), false);
});

void test('a skip key written as a template literal runs nothing', () => {
  const content = `${IMPORT}test[\`skip\`]('seller init', async () => { ${CALL} });\n`;
  assert.equal(runsCommand(PATH, content, WORDS, NONE), false);
});

void test('a skip alias through a comma expression runs nothing', () => {
  const content = `${IMPORT}const it = (0, test.skip);\nit('seller init', async () => { ${CALL} });\n`;
  assert.equal(runsCommand(PATH, content, WORDS, NONE), false);
});

void test('a skip destructured from the test object runs nothing', () => {
  const content = `${IMPORT}const { skip: pending } = test;\npending('seller init', async () => { ${CALL} });\n`;
  assert.equal(runsCommand(PATH, content, WORDS, NONE), false);
});

void test('a test without the node:test import runs nothing', () => {
  const content = `test('seller init', async () => { ${CALL} });\n`;
  assert.equal(runsCommand(PATH, content, WORDS, NONE), false);
});

void test('a test function declared locally, not imported, runs nothing', () => {
  const content = `const test = (name: string, body: () => unknown) => name && body;\ntest('seller init', async () => { ${CALL} });\n`;
  assert.equal(runsCommand(PATH, content, WORDS, NONE), false);
});

void test('an options name declared twice is not followed, so the case runs nothing', () => {
  const content = `${IMPORT}const opts = {};\nfunction group() {\n  const opts = { skip: true };\n  return opts;\n}\nvoid test('seller init', opts, async () => { ${CALL} });\n`;
  assert.equal(runsCommand(PATH, content, WORDS, NONE), false);
});

void test('an argument array held in a variable is followed when it runs the command', () => {
  const content = `${IMPORT}const argv = ['seller', 'init'];\nvoid test('seller init', async () => { await cli(argv); });\n`;
  assert.equal(runsCommand(PATH, content, WORDS, NONE), true);
});

void test('a support helper that is only referenced, not called, is not coverage', () => {
  const content =
    "import { runInit } from '../support/cli-e2e-init';\nvoid runInit;\n";
  assert.equal(
    usesHelper(PATH, content, 'tests/support/cli-e2e-init.ts'),
    false,
  );
});

void test('a support helper that is called is coverage', () => {
  const content =
    "import test from 'node:test';\nimport { runInit } from '../support/cli-e2e-init';\nvoid test('seller init', () => runInit());\n";
  assert.equal(
    usesHelper(PATH, content, 'tests/support/cli-e2e-init.ts'),
    true,
  );
});

void test('a pending command with a hoisted argument array in an ungated case must move to tests', () => {
  const issues = cliE2eCoverageIssues(
    ['seller init'],
    {
      tests: {},
      exceptions: {
        'seller init': {
          kind: CLI_E2E_EXCEPTION_KINDS.PENDING,
          reason: 'Needs the native transport, so it is gated in CI for now.',
        },
      },
    },
    new Map([
      [
        'tests/lab/cli-e2e-init.test.ts',
        `${IMPORT}const argv = ['seller', 'init'];\nvoid test('seller init runs', async () => { await cli(argv); });\n`,
      ],
    ]),
  );
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /move it to tests/);
});
