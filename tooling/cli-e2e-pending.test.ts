import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CLI_E2E_EXCEPTION_KINDS,
  cliE2eCoverageIssues,
} from './cli-e2e-coverage';

const COMMANDS = ['seller start'];
const EXCEPTIONS = {
  'seller start': {
    kind: CLI_E2E_EXCEPTION_KINDS.PENDING,
    reason: 'The command still needs a case that runs in CI.',
  },
};
const COVERAGE = { tests: {}, exceptions: EXCEPTIONS };
const LAB = 'tests/lab/cli-e2e-start.test.ts';

void test('a pending command with an ungated lab case must move to tests', () => {
  const files = new Map([
    [
      LAB,
      "import test from 'node:test';\nvoid test('seller start runs', async () => { await cli(['seller', 'start']); });\n",
    ],
  ]);
  const issues = cliE2eCoverageIssues(COMMANDS, COVERAGE, files);
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /move it to tests/);
});

void test('a case requiring native transport must count because the CI shard enforces it', () => {
  const files = new Map([
    [
      LAB,
      "import test from 'node:test';\nvoid test('seller start runs', { skip: NATIVE_CAPABILITY.transportSkip }, async () => { await cli(['seller', 'start']); });\n",
    ],
  ]);
  const issues = cliE2eCoverageIssues(COMMANDS, COVERAGE, files);
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /move it to tests/);
});

void test('other skips and todo cases stay pending', () => {
  for (const options of [
    'skip: true',
    'skip: other.transportSkip',
    'todo: NATIVE_CAPABILITY.transportSkip',
    'skip: NATIVE_CAPABILITY.transportSkip, todo: true',
  ]) {
    const files = new Map([
      [
        LAB,
        `import test from 'node:test';\nvoid test('seller start runs', { ${options} }, async () => { await cli(['seller', 'start']); });\n`,
      ],
    ]);
    assert.deepEqual(cliE2eCoverageIssues(COMMANDS, COVERAGE, files), []);
  }
});
