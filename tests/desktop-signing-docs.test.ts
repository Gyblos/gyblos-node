import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { REPOSITORY_ROOT } from './support/node-config-fixtures';

const read = (path: string) =>
  readFileSync(join(REPOSITORY_ROOT, path), 'utf8');
const names = (text: string) =>
  [...new Set(text.match(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g))].sort();
const links = (text: string) => [...new Set(text.match(/\]\([^)]+\)/g))].sort();

void test('the Spanish signing guide names the same secrets, variables and links as the English one', () => {
  const english = read('docs/desktop-signing.md');
  const spanish = read('docs/desktop-signing.es.md');
  assert.deepEqual(names(spanish), names(english));
  assert.deepEqual(
    links(spanish).filter((link) => !link.includes('desktop-signing')),
    links(english).filter((link) => !link.includes('desktop-signing')),
  );
  const workflow = read('.github/workflows/desktop-packages.yml');
  for (const name of names(english).filter((name) =>
    /^(MACOS|APPLE)_/.test(name),
  ))
    assert.ok(workflow.includes(name), name);
  for (const text of [english, spanish, workflow])
    assert.doesNotMatch(text, /WINDOWS_|AZURE_|Authenticode|jsign/);
});
