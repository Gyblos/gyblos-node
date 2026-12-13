import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

function pinnedTypescript(root: string): string {
  const manifest: unknown = JSON.parse(
    readFileSync(join(root, 'package.json'), 'utf8'),
  );
  const devDependencies =
    typeof manifest === 'object' && manifest !== null
      ? (manifest as { devDependencies?: Record<string, string> })
          .devDependencies
      : undefined;
  const version = devDependencies?.typescript;
  if (typeof version !== 'string')
    throw new Error('package.json pins no typescript version');
  return version;
}

void test('the stack page quotes the pinned TypeScript version', () => {
  const root = process.cwd();
  const page = readFileSync(join(root, 'docs', 'stack.md'), 'utf8');
  const quoted = /TS (\d+\.\d+(?:\.\d+)?)/.exec(page);
  assert.ok(quoted?.[1], 'docs/stack.md quotes no TypeScript version');
  assert.equal(quoted[1], pinnedTypescript(root));
});
