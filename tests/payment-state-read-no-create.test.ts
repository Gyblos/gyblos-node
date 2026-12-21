import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { chmod, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import {
  batchPoolPathsIn,
  batchSessionPathsIn,
} from '@gyblos/config/home-payments';
import {
  inspectBatchPool,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { PRIVATE_FILE_CODES } from '@gyblos/runtime/constants';
import {
  checkPrivatePaymentPaths,
  ensurePrivatePaymentPaths,
} from '@gyblos/runtime/private-file';

function removeAfterLstat(t: TestContext, target: string, removed: string) {
  const original = fs.lstat;
  let fired = false;
  t.mock.method(fs, 'lstat', async (...args: Parameters<typeof fs.lstat>) => {
    const result = await original(...args);
    if (!fired && String(args[0]) === target) {
      fired = true;
      await rm(removed, { recursive: true, force: true });
    }
    return result;
  });
  syncBuiltinESMExports();
  return () => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  };
}

const absent = (path: string) =>
  stat(path).then(
    () => false,
    (error: NodeJS.ErrnoException) => error.code === 'ENOENT',
  );

void test('a channel state read never recreates a channel directory removed while it reads and stays unavailable', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gyb-read-no-create-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = batchSessionPathsIn({ GYBLOS_HOME: root }, 'buyer');
  await ensurePrivatePaymentPaths(paths);
  await writeFile(paths.state, '{}', { mode: 0o600 });
  const restore = removeAfterLstat(t, paths.state, paths.directory);
  let read: unknown;
  try {
    read = await inspectBatchSession(paths).catch((error: unknown) => error);
  } finally {
    restore();
  }
  assert.equal(await absent(paths.directory), true);
  assert.equal(
    read instanceof Error && 'code' in read ? read.code : read,
    SESSION_CODES.UNAVAILABLE,
  );
});

void test('a pool state read never recreates a payment directory removed while it reads', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gyb-read-no-create-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = batchPoolPathsIn({ GYBLOS_HOME: root });
  await ensurePrivatePaymentPaths(paths);
  const restore = removeAfterLstat(t, paths.directory, paths.directory);
  let read: unknown;
  try {
    read = await inspectBatchPool(paths).catch((error: unknown) => error);
  } finally {
    restore();
  }
  assert.equal(await absent(paths.directory), true);
  assert.deepEqual(read, []);
});

void test(
  'a payment path check reads a missing directory as absent and refuses an exposed one',
  { skip: process.platform === 'win32' },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'gyb-read-no-create-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const paths = batchSessionPathsIn({ GYBLOS_HOME: root }, 'buyer');
    assert.equal(await checkPrivatePaymentPaths(paths), false);
    assert.equal(await absent(paths.directory), true);
    await ensurePrivatePaymentPaths(paths);
    assert.equal(await checkPrivatePaymentPaths(paths), true);
    await chmod(paths.directory, 0o755);
    await assert.rejects(checkPrivatePaymentPaths(paths), {
      code: PRIVATE_FILE_CODES.UNAVAILABLE,
    });
  },
);
