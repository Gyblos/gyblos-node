import assert from 'node:assert/strict';
import test from 'node:test';

import { runsCommand } from './cli-e2e-calls';

const PATH = 'tests/lab/cli-e2e-example.test.ts';
const WORDS = ['seller', 'start'];
const NONE: ReadonlySet<string> = new Set();
const CALL = "await cli(['seller', 'start']);";

void test('a test registered through a skip alias runs nothing', () => {
  const content = `import test from 'node:test';\nconst it = test.skip;\nit('seller start', async () => { ${CALL} });\n`;
  assert.equal(runsCommand(PATH, content, WORDS, NONE), false);
});

void test('a test registered through a todo alias runs nothing', () => {
  const content = `import test from 'node:test';\nconst later = test.todo;\nlater('seller start', async () => { ${CALL} });\n`;
  assert.equal(runsCommand(PATH, content, WORDS, NONE), false);
});

void test('a plain alias of test still runs the command', () => {
  const content = `import test from 'node:test';\nconst it = test;\nit('seller start', async () => { ${CALL} });\n`;
  assert.equal(runsCommand(PATH, content, WORDS, NONE), true);
});
