import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
] as const;

function wranglerVersions(path: string): unknown[] {
  const manifest: unknown = JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
  if (typeof manifest !== 'object' || manifest === null) return [];
  const versions: unknown[] = [];
  for (const field of DEPENDENCY_FIELDS) {
    const dependencies: unknown = Reflect.get(manifest, field);
    if (typeof dependencies !== 'object' || dependencies === null) continue;
    const version: unknown = Reflect.get(dependencies, 'wrangler');
    if (version !== undefined) versions.push(version);
  }
  return versions;
}

void test('every workspace package that declares Wrangler pins the root version', () => {
  const [root, ...others] = wranglerVersions('package.json');
  assert.equal(typeof root, 'string');
  assert.match(String(root), /^\d+\.\d+\.\d+$/);
  assert.deepEqual(others, []);
  const manifests = execFileSync('git', ['ls-files', '-z', '*package.json'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
    .split('\0')
    .filter((path) => path.length > 0 && path !== 'package.json');
  for (const path of manifests)
    for (const version of wranglerVersions(path))
      assert.equal(version, root, path);
});
