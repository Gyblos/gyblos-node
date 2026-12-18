import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { CLI_COMMAND_TABLES, cliCommandPaths } from './cli-e2e-coverage';
import { cliSourceFiles } from './cli-literal-words';

void test('a command table that the command derivation does not consume is refused, not ignored', () => {
  const tables = { ...CLI_COMMAND_TABLES, probe: { ZZ: 'zzprobe' } };
  assert.throws(() => cliCommandPaths(tables), /probe/);
});

void test('an apps/node/src with no TypeScript source is refused rather than passing with nothing to scan', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cli-empty-sources-'));
  try {
    await mkdir(join(root, 'apps/node/src'), { recursive: true });
    await assert.rejects(cliSourceFiles(root), /no TypeScript source/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
