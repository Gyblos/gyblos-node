import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function wranglerVersion(path: string): string | undefined {
  const manifest: unknown = JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
  if (typeof manifest !== 'object' || manifest === null) return undefined;
  for (const field of ['dependencies', 'devDependencies'] as const) {
    if (!(field in manifest)) continue;
    const dependencies: unknown = Reflect.get(manifest, field);
    if (typeof dependencies !== 'object' || dependencies === null) continue;
    const version: unknown = Reflect.get(dependencies, 'wrangler');
    if (typeof version === 'string') return version;
  }
  return undefined;
}

void test('every workspace package that declares Wrangler pins the root version', () => {
  const root = wranglerVersion('package.json');
  assert.match(root ?? '', /^\d+\.\d+\.\d+$/);
  const manifests = execFileSync('git', ['ls-files', '-z', '*package.json'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
    .split('\0')
    .filter((path) => path.length > 0 && path !== 'package.json');
  const declared = manifests.filter((path) => wranglerVersion(path));
  assert.ok(declared.length > 0);
  for (const path of declared) assert.equal(wranglerVersion(path), root, path);
});
