import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

void test('check includes the docs validation CI always runs', async () => {
  const pkg = JSON.parse(await readFile('package.json', 'utf8'));
  const check = pkg.scripts.check as string;
  assert.ok(check.includes('pnpm docs:build'), 'pnpm docs:build');
  assert.ok(check.includes('pnpm docs:test'), 'pnpm docs:test');
  assert.ok(
    check.indexOf('pnpm docs:build') < check.indexOf('pnpm docs:test'),
    'docs:build must precede docs:test',
  );
});
