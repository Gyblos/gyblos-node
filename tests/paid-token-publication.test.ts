import assert from 'node:assert/strict';
import { link, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { PAID_BUYER } from '@gyblos/buyer/constants';
import { finishPaidToken, paidToken } from '@gyblos/buyer/paid-token';
import {
  acquireProcessLock,
  privateTemporaryPath,
} from '@gyblos/runtime/private-file';

const { tokenFile } = PAID_BUYER;

async function home(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-token-'));
  const path = join(root, tokenFile);
  const token = await paidToken(path);
  const lockPath = join(root, 'runtime.lock');
  const held = await acquireProcessLock(lockPath);
  t.after(async () => {
    await held.release();
    await rm(root, { recursive: true, force: true });
  });
  return {
    path,
    keeps: async () => (await paidToken(path)) === token,
    finish: () => finishPaidToken(path, lockPath, held),
    names: async () =>
      (await readdir(root)).filter((name) => name.startsWith(tokenFile)).sort(),
  };
}

for (const [version, temporary] of [
  ['this version', privateTemporaryPath],
  ['beta.21', (path: string) => `${path}.0123456789abcdef.tmp`],
] as const)
  void test(`a token left with the temporary name of ${version} keeps its value and loses that name`, async (t) => {
    const { path, keeps, finish, names } = await home(t);
    await link(path, temporary(path));
    await assert.rejects(paidToken(path));
    await finish();
    assert.ok(await keeps());
    assert.deepEqual(await names(), [tokenFile]);
  });

void test('a token with any other second name, or with three names, stays refused', async (t) => {
  for (const suffixes of [
    ['.old'],
    ['.0123456789abcde.tmp'],
    ['.old.0123456789abcdef.tmp'],
    ['.0123456789abcdef.tmp', '.fedcba9876543210.tmp'],
  ]) {
    const { path, finish, names } = await home(t);
    for (const suffix of suffixes) await link(path, path + suffix);
    const left = await names();
    await finish();
    assert.deepEqual(await names(), left);
    await assert.rejects(paidToken(path));
  }
});
