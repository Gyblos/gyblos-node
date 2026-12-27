import assert from 'node:assert/strict';
import test from 'node:test';

import { ESLint, Linter } from 'eslint';

const eslint = new ESLint();

void test('tests and lab tools cannot wait in a loop that has no limit', async () => {
  const linter = new Linter();
  const reported = async (path: string, code: string) => {
    const config = await eslint.calculateConfigForFile(path);
    const rule = config?.rules?.['no-restricted-syntax'];
    assert.ok(rule);
    return linter.verify(code, { rules: { 'no-restricted-syntax': rule } })
      .length;
  };
  for (const path of [
    'tests/lab/a.test.ts',
    'tests/support/a.ts',
    'lab/a.ts',
  ]) {
    for (const code of [
      'while (sent() === before) await delay(50);',
      'while (await running()) { await delay(50); }',
      'while (!ready) await sleep(50);',
    ])
      assert.equal(await reported(path, `async () => { ${code} }`), 1, code);
    for (const code of [
      'while (!ready() && Date.now() < deadline) await delay(50);',
      'while (active()) await delay(10, undefined, { signal });',
      'while (!ready()) { if (Date.now() > deadline) throw late; await delay(5); }',
      'while (more) await read();',
    ])
      assert.equal(await reported(path, `async () => { ${code} }`), 0, code);
  }
});
