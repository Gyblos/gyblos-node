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

void test('an alias name declared again as a no-op const runs nothing', () => {
  const content = `import test from 'node:test';\n{ const t = test; }\n{\n  const t = (name: string, fn: () => unknown) => {};\n  t('seller start', async () => { ${CALL} });\n}\n`;
  assert.equal(runsCommand(PATH, content, WORDS, NONE), false);
});

void test('an alias of test declared inside a function does not make a same-named const a test', () => {
  const content = `import { test } from 'node:test';\nfunction make() { const it = test; return it; }\nconst it = (name: string, fn: () => unknown) => {};\nit('a', async () => { ${CALL} });\n`;
  assert.equal(runsCommand(PATH, content, WORDS, NONE), false);
});

void test('an alias of test declared inside a function does not make a same-named function a test', () => {
  const content = `import { test } from 'node:test';\nfunction make() { const it = test; return it; }\nfunction it(name: string, fn: () => unknown) {}\nit('a', async () => { ${CALL} });\n`;
  assert.equal(runsCommand(PATH, content, WORDS, NONE), false);
});

void test('an alias of test declared inside a function does not make an imported name a test', () => {
  const content = `import { test } from 'node:test';\nimport { it } from './noop';\nfunction make() { const it = test; return it; }\nit('a', async () => { ${CALL} });\n`;
  assert.equal(runsCommand(PATH, content, WORDS, NONE), false);
});

void test('an alias name declared again inside a test body runs nothing', () => {
  const content = `import test from 'node:test';\nconst it = test;\nvoid test('shadow', async () => {\n  const it = (name: string, fn: () => unknown) => undefined;\n  it('seller start', async () => { ${CALL} });\n});\n`;
  assert.equal(runsCommand(PATH, content, WORDS, NONE), false);
});

void test('an alias name declared again as a no-op function runs nothing', () => {
  const content = `import test from 'node:test';\n{ const t = test; }\n{\n  function t(name: string, fn: () => unknown) {}\n  t('seller start', async () => { ${CALL} });\n}\n`;
  assert.equal(runsCommand(PATH, content, WORDS, NONE), false);
});
