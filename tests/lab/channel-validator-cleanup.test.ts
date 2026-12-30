import assert from 'node:assert/strict';
import { mkdir, mkdtempDisposable, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { validatorChannel } from './channel-validator';

let isolated: Awaited<ReturnType<typeof mkdtempDisposable>> | undefined;
const sibling = 'gyb-validator-sibling';
after(async () => {
  if (!isolated) return;
  try {
    assert.deepEqual(await readdir(isolated.path), [sibling]);
  } finally {
    await isolated.remove();
  }
});
void test('C01 a failed channel setup keeps sibling directories and releases only its own validator home at teardown', async (t) => {
  isolated = await mkdtempDisposable(join(tmpdir(), 'gyb-cleanup-test-'));
  await mkdir(join(isolated.path, sibling));
  const key = process.platform === 'win32' ? 'TEMP' : 'TMPDIR';
  const prior = process.env[key];
  process.env[key] = isolated.path;
  try {
    const failure = new Error('synthetic setup failure');
    await assert.rejects(
      validatorChannel(t, '12'.repeat(32), '34'.repeat(32), true, 2, {
        get cold(): boolean {
          throw failure;
        },
      }),
      (error) => error === failure,
    );
    assert.equal((await readdir(isolated.path)).length, 2);
  } finally {
    if (prior === undefined) delete process.env[key];
    else process.env[key] = prior;
  }
});
