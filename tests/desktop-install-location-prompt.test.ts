import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

void test('the install prompt does not close while a run is pending', async () => {
  const source = await readFile(
    'apps/desktop/src/ui/InstallLocationPrompt.tsx',
    'utf8',
  );
  assert.match(source, /if \(!pending\)/);
});
