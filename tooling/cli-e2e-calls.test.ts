import assert from 'node:assert/strict';
import test from 'node:test';

import { cliE2eCoverageIssues, type CliE2eCoverage } from './cli-e2e-coverage';

const LAB = 'tests/lab/cli-e2e-renewal.test.ts';

function coverage(
  tests: Readonly<Record<string, readonly string[]>>,
): CliE2eCoverage {
  return { tests, exceptions: {} };
}

void test('a command in a test whose options constant skips it does not cover the command', () => {
  const gated = new Map<string, string>([
    [
      LAB,
      "import test from 'node:test';\nconst OPTIONS = { skip: NATIVE.transportSkip, timeout: 1 };\nvoid test('renewal', OPTIONS, async () => {\n  await buyer.run(['buyer', 'chat']);\n});\n",
    ],
  ]);
  const issues = cliE2eCoverageIssues(
    ['buyer chat'],
    coverage({ 'buyer chat': [LAB] }),
    gated,
  );
  assert.equal(issues.length, 1);
  assert.match(issues[0] ?? '', /^buyer chat: .*does not run it/);
});

void test('a command in a test whose options constant does not skip it covers the command', () => {
  const ungated = new Map<string, string>([
    [
      LAB,
      "import test from 'node:test';\nconst OPTIONS = { timeout: 1 };\nvoid test('renewal', OPTIONS, async () => {\n  await buyer.run(['buyer', 'chat']);\n});\n",
    ],
  ]);
  assert.deepEqual(
    cliE2eCoverageIssues(
      ['buyer chat'],
      coverage({ 'buyer chat': [LAB] }),
      ungated,
    ),
    [],
  );
});

void test('a command in a test whose options come from an import or spread another object does not cover the command', () => {
  for (const options of [
    'IMPORTED',
    '{ ...BASE, timeout: 1 }',
    "{ ['skip']: true }",
  ]) {
    const hidden = new Map<string, string>([
      [
        LAB,
        `void test('renewal', ${options}, async () => {\n  await buyer.run(['buyer', 'chat']);\n});\n`,
      ],
    ]);
    const issues = cliE2eCoverageIssues(
      ['buyer chat'],
      coverage({ 'buyer chat': [LAB] }),
      hidden,
    );
    assert.equal(issues.length, 1, options);
    assert.match(issues[0] ?? '', /does not run it/, options);
  }
});

void test('a command in a test called through a skip alias or a string-keyed skip does not cover the command', () => {
  for (const call of [
    "test['skip']('renewal', async () => {\n  await buyer.run(['buyer', 'chat']);\n});\n",
    "skip('renewal', async () => {\n  await buyer.run(['buyer', 'chat']);\n});\n",
  ]) {
    const aliased = new Map<string, string>([[LAB, call]]);
    const issues = cliE2eCoverageIssues(
      ['buyer chat'],
      coverage({ 'buyer chat': [LAB] }),
      aliased,
    );
    assert.equal(issues.length, 1, call);
    assert.match(issues[0] ?? '', /does not run it/, call);
  }
});

void test('a subcommand call does not cover the command group it extends, and a flag does', () => {
  const group = ['buyer channels', 'buyer channels close'];
  const subcommand = new Map<string, string>([
    [
      LAB,
      "import test from 'node:test';\nvoid test('close', async () => {\n  await buyer.run(['buyer', 'channels', 'close', id]);\n});\n",
    ],
  ]);
  const fromSubcommand = cliE2eCoverageIssues(
    group,
    coverage({ 'buyer channels': [LAB], 'buyer channels close': [LAB] }),
    subcommand,
  );
  assert.equal(fromSubcommand.length, 1);
  assert.match(fromSubcommand[0] ?? '', /^buyer channels: .*does not run it/);
  const flagged = new Map<string, string>([
    [
      LAB,
      "import test from 'node:test';\nvoid test('list', async () => {\n  await buyer.run(['buyer', 'channels', '--json']);\n  await buyer.run(['buyer', 'channels', 'close', id]);\n});\n",
    ],
  ]);
  assert.deepEqual(
    cliE2eCoverageIssues(
      group,
      coverage({ 'buyer channels': [LAB], 'buyer channels close': [LAB] }),
      flagged,
    ),
    [],
  );
});
