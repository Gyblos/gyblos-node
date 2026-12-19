import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, readFile, rm, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { test } from 'node:test';

import { recoverBatchPool } from '@gyblos/payments-upto/batch-session';

import { ABSENCE_PREPARATIONS, batchAbsenceRig } from './support/batch-absence';

void test('a pool recovery refused for an unsafe pool directory does not clear the lock of a dead owner', async (t) => {
  const rig = await batchAbsenceRig(t, ABSENCE_PREPARATIONS.FULL);
  const { paths } = rig.options;
  const deadPid = spawnSync(process.execPath, ['-e', '0']).pid!;
  await rm(paths.lock, { force: true });
  await writeFile(
    paths.lock,
    JSON.stringify({ pid: deadPid, host: hostname() }),
    { mode: 0o600 },
  );
  const before = await readFile(paths.lock, 'utf8');
  await chmod(paths.directory, 0o755);
  t.after(() => chmod(paths.directory, 0o700));

  await assert.rejects(recoverBatchPool(rig.options));
  assert.equal(
    await readFile(paths.lock, 'utf8').catch(() => undefined),
    before,
  );
});
