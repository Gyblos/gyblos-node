import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const compact = (text: string) => text.replaceAll(/\s/g, '');

void test('no package.json repeats a key', () => {
  const manifests = execFileSync(
    'git',
    ['ls-files', 'package.json', '**/package.json'],
    { encoding: 'utf8' },
  )
    .split('\n')
    .filter(Boolean);
  assert.ok(manifests.length > 1);
  const repeated = manifests.filter((path) => {
    const text = readFileSync(path, 'utf8');
    return compact(text) !== compact(JSON.stringify(JSON.parse(text)));
  });
  assert.deepEqual(repeated, []);
});
