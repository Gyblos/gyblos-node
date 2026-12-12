import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { cliE2eFiles } from './cli-e2e-coverage';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
void test('cliE2eFiles reads only regular CLI E2E lab tests and CLI E2E support helpers', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-cli-e2e-coverage-'));
  try {
    await mkdir(join(root, 'tests', 'lab'), { recursive: true });
    await mkdir(join(root, 'tests', 'support'), { recursive: true });
    await writeFile(join(root, 'tests', 'lab', 'cli-e2e-one.test.ts'), 'a');
    await writeFile(join(root, 'tests', 'lab', 'other.test.ts'), 'b');
    await writeFile(join(root, 'tests', 'support', 'cli-e2e-helper.ts'), 'c');
    await writeFile(join(root, 'tests', 'support', 'fake-openai.ts'), 'd');
    const found = await cliE2eFiles(root);
    assert.deepEqual([...found.keys()].sort(), [
      'tests/lab/cli-e2e-one.test.ts',
      'tests/support/cli-e2e-helper.ts',
    ]);
    assert.equal(found.get('tests/lab/cli-e2e-one.test.ts'), 'a');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

void test('cliE2eFiles refuses a CLI E2E file that is a symbolic link instead of skipping it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-cli-e2e-linked-'));
  try {
    await mkdir(join(root, 'tests', 'lab'), { recursive: true });
    await writeFile(join(root, 'outside.ts'), 'e');
    await symlink(
      join(root, 'outside.ts'),
      join(root, 'tests', 'lab', 'cli-e2e-linked.test.ts'),
    );
    await assert.rejects(cliE2eFiles(root), /cli-e2e-linked\.test\.ts/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

void test('cliE2eFiles refuses a test directory that is a symbolic link', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-cli-e2e-link-'));
  try {
    const outside = join(root, 'outside');
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, 'cli-e2e-one.test.ts'), 'a');
    await mkdir(join(root, 'tests', 'support'), { recursive: true });
    await symlink(outside, join(root, 'tests', 'lab'));
    await assert.rejects(cliE2eFiles(root), /real directory/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
