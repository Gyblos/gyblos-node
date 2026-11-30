import assert from 'node:assert/strict';
import test from 'node:test';

import pkg from '../package.json' with { type: 'json' };

void test('check includes the docs validation CI always runs', () => {
  const check = pkg.scripts.check;
  const commands = check.split('&&').map((command) => command.trim());
  const build = commands.indexOf('pnpm docs:build');
  const testDocs = commands.indexOf('pnpm docs:test');
  assert.notEqual(build, -1, 'pnpm docs:build');
  assert.notEqual(testDocs, -1, 'pnpm docs:test');
  assert.ok(build < testDocs, 'docs:build must precede docs:test');
});
