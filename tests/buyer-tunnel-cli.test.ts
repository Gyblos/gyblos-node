import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

void test('tunnel status on a fresh home reports stopped without acquiring a connector', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-tunnel-status-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const entry = fileURLToPath(
    new URL('../apps/node/src/bin.ts', import.meta.url),
  );
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', entry, 'buyer', 'tunnel', 'status', '--json'],
    {
      encoding: 'utf8',
      env: { ...process.env, GYBLOS_HOME: home },
      timeout: 10000,
    },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { running: false });
  assert.deepEqual(await readdir(home), []);
});
