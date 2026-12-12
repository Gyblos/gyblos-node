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
  assert.equal(usesHelper(CASE, content, SUPPORT), false);
});

void test('a support helper called at the top level of a case file is not used', () => {
  const content = `${IMPORT}${HELPER_IMPORT}await run();\n`;
  assert.equal(usesHelper(CASE, content, SUPPORT), false);
});

void test('a helper imported from another module with the same file name is not used', () => {
  const content = `${IMPORT}import { run } from '@other/pkg/cli-e2e-example';\ntest('start', async () => {\n  await run();\n});\n`;
  assert.equal(usesHelper(CASE, content, SUPPORT), false);
});

void test('a helper imported with its .ts extension is used', () => {
  const content = `${IMPORT}import { run } from '../support/cli-e2e-example.ts';\ntest('start', async () => {\n  await run();\n});\n`;
  assert.equal(usesHelper(CASE, content, SUPPORT), true);
});

void test('a sibling file with the helper name in the case directory is not the helper', () => {
  const content = `${IMPORT}import { run } from './cli-e2e-example';\ntest('start', async () => {\n  await run();\n});\n`;
  assert.equal(usesHelper(CASE, content, SUPPORT), false);
});

void test('a support helper called inside a running test is used', () => {
  const content = `${IMPORT}${HELPER_IMPORT}test('start', async () => {\n  await run();\n});\n`;
  assert.equal(usesHelper(CASE, content, SUPPORT), true);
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

void test('an argument array declared twice in a file does not credit a command through the other declaration', () => {
  const content = `${IMPORT}test('seller rpc', { skip: true }, async () => {\n  const args = ['seller', 'rpc'];\n  await run(args);\n});\ntest('buyer sellers', async () => {\n  const args = ['buyer', 'sellers'];\n  await run(args);\n});\n`;
  assert.equal(runsCommand(CASE, content, ['seller', 'rpc'], NONE), false);
});

void test('an argument array reassigned after its declaration does not credit a command', () => {
  const content = `${IMPORT}test('start', async () => {\n  let args = ['seller', 'start'];\n  args = ['buyer', 'x'];\n  await run(args);\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});

void test('describe.only is not a suite, so the tests inside it do not run with an options constant that skips it', () => {
  const content = `${IMPORT}import { describe } from 'node:test';\nconst GATED = { skip: true };\ndescribe.only('suite', GATED, () => {\n  test('start', async () => {\n    ${CALL}\n  });\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});

void test('a let alias of test that is reassigned to a skip does not run the case', () => {
  const content = `${IMPORT}let t = test;\nt = test.skip;\nt('start', async () => {\n  ${CALL}\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});

void test('a test method of an object that is not node:test does not run a case', () => {
  const content = `const lab = { test(_name: string, _fn: () => void) {} };\nlab.test('start', async () => {\n  ${CALL}\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});

void test('a test registered inside an unknown top-level call does not run a case', () => {
  const content = `${IMPORT}const wrap = (fn: () => void) => fn();\nwrap(() => {\n  test('start', async () => {\n    ${CALL}\n  });\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});

void test('a const argument array declared once runs the case', () => {
  const content = `${IMPORT}test('start', async () => {\n  const args = ['seller', 'start'];\n  await run(args);\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), true);
});

void test('a subtest of a running test runs the case', () => {
  const content = `${IMPORT}test('parent', async (t) => {\n  await t.test('start', async () => {\n    ${CALL}\n  });\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), true);
});

void test('a namespace suite runs the tests inside it', () => {
  const content = `import * as nt from 'node:test';\nnt.describe('suite', () => {\n  nt.test('start', async () => {\n    ${CALL}\n  });\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), true);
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

void test('a support helper whose name a test body redeclares locally is not used', () => {
  const content = `${IMPORT}${HELPER_IMPORT}test('start', async () => {\n  const run = async () => {};\n  await run();\n});\n`;
  assert.equal(usesHelper(CASE, content, SUPPORT), false);
});

void test('a test registered in a plain function that a skipped suite calls does not run a case', () => {
  const content = `${IMPORT}import { describe } from 'node:test';\nfunction cases() {\n  test('start', async () => {\n    ${CALL}\n  });\n}\ndescribe.skip('suite', () => {\n  cases();\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});

void test('a test registered in a function that nothing calls does not run a case', () => {
  const content = `${IMPORT}const unused = () => {\n  test('start', async () => {\n    ${CALL}\n  });\n};\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});

void test('a let alias of a skip method that runs a subtest does not credit the subtest', () => {
  const content = `${IMPORT}test('parent', async () => {\n  let sub = test.skip;\n  await sub('start', async () => {\n    ${CALL}\n  });\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});

void test('a skip method bound with a call to a const does not credit the subtest', () => {
  const content = `${IMPORT}test('parent', async () => {\n  const sub = test.skip.bind(test);\n  await sub('start', async () => {\n    ${CALL}\n  });\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});

void test('an alias reassigned to a skip method does not credit the subtest', () => {
  const content = `${IMPORT}test('parent', async () => {\n  let sub = test;\n  sub = test.skip;\n  await sub('start', async () => {\n    ${CALL}\n  });\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});

void test('a test registered in a class constructor that nothing runs does not run a case', () => {
  const content = `${IMPORT}class Cases {\n  constructor() {\n    test('start', async () => {\n      ${CALL}\n    });\n  }\n}\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});

void test('a test registered in an object getter that nothing reads does not run a case', () => {
  const content = `${IMPORT}const holder = {\n  get cases() {\n    test('start', async () => {\n      ${CALL}\n    });\n    return 1;\n  },\n};\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});

void test('a chained alias of a skip method does not credit the subtest', () => {
  const content = `${IMPORT}test('parent', async () => {\n  const first = test.skip;\n  const sub = first;\n  await sub('start', async () => {\n    ${CALL}\n  });\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});

void test('a skip destructured from a namespace import does not credit the subtest', () => {
  const content = `import * as nt from 'node:test';\nnt.test('parent', async () => {\n  const { skip: sub } = nt;\n  await sub('start', async () => {\n    ${CALL}\n  });\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});

void test('a subtest callee chosen by a conditional that can be skip does not credit the subtest', () => {
  const content = `${IMPORT}test('parent', async () => {\n  const sub = Math.random() > 2 ? test : test.skip;\n  await sub('start', async () => {\n    ${CALL}\n  });\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});

void test('a skip method taken from a loop over an array does not credit the subtest', () => {
  const content = `${IMPORT}test('parent', async () => {\n  for (const sub of [test.skip]) {\n    await sub('start', async () => {\n      ${CALL}\n    });\n  }\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});

void test('a skip method passed as a callback parameter does not credit the subtest', () => {
  const content = `${IMPORT}test('parent', async () => {\n  [test.skip].forEach((sub) => sub('start', async () => {\n    ${CALL}\n  }));\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});

void test('a call inside a function written in a running test, which nothing calls, does not run a case', () => {
  const content = `${IMPORT}test('parent', async () => {\n  const unused = async () => {\n    ${CALL}\n  };\n  void unused;\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});

void test('a test inside a suite function argument that is not the callback does not run a case', () => {
  const content = `import { describe } from 'node:test';\n${IMPORT}describe('suite', () => {}, () => {\n  test('start', async () => {\n    ${CALL}\n  });\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});

void test('a test registered in a class static block does not run a case', () => {
  const content = `${IMPORT}class Cases {\n  static {\n    test('start', async () => {\n      ${CALL}\n    });\n  }\n}\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});

void test('a named function expression that shadows a support helper does not use the helper', () => {
  const content = `${IMPORT}${HELPER_IMPORT}test('start', async () => {\n  const f = async function run(args: string[]) {\n    return run(args);\n  };\n  await f(['seller']);\n});\n`;
  assert.equal(usesHelper(CASE, content, SUPPORT), false);
});

void test('a generator test callback runs nothing, because node:test never iterates it', () => {
  const content = `${IMPORT}test('start', function* () {\n  yield cli(['seller', 'start']);\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});

void test('an async generator test callback runs nothing, because node:test never iterates it', () => {
  const content = `${IMPORT}test('start', async function* () {\n  yield cli(['seller', 'start']);\n});\n`;
  assert.equal(runsCommand(CASE, content, WORDS, NONE), false);
});
