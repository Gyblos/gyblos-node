import assert from 'node:assert/strict';
import {
  chmod,
  copyFile,
  link,
  mkdtemp,
  readdir,
  rename,
  rm,
  symlink,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { FILE_MODES } from '@gyblos/config';
import { PRIVATE_FILE_CODES } from '@gyblos/runtime/constants';
import {
  acquireProcessLock,
  ensurePrivatePaymentPaths,
  privateTemporaryPath,
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';
import { finishPrivatePublication } from '@gyblos/runtime/private-file-publication';

const MAX = 1024;
const TEXT = '{"synthetic":1}';
const NAME = 'journal.json';
const REFUSED = { code: PRIVATE_FILE_CODES.UNAVAILABLE };

async function journal(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-publication-'));
  const directory = join(root, 'channel');
  const paths = {
    directory,
    state: join(directory, NAME),
    lock: join(directory, 'journal.lock'),
  };
  await ensurePrivatePaymentPaths(paths);
  await writePrivateFile(paths.state, TEXT, MAX, { exclusive: true });
  const lock = await acquireProcessLock(join(root, 'index.lock'));
  t.after(async () => {
    await lock.release();
    await rm(root, { recursive: true, force: true });
  });
  return {
    root,
    paths,
    lock,
    names: async () => (await readdir(directory)).sort(),
  };
}
type Journal = Awaited<ReturnType<typeof journal>>;

async function staysRefused({ paths, lock, names }: Journal) {
  const before = await names();
  await finishPrivatePublication(paths, lock);
  assert.deepEqual(await names(), before);
  await assert.rejects(readPrivateFile(paths.state, MAX), REFUSED);
}

void test('a journal left with its own temporary name loses only that name', async (t) => {
  const { paths, lock, names } = await journal(t);
  const other = privateTemporaryPath(paths.state);
  await copyFile(paths.state, other);
  await link(paths.state, privateTemporaryPath(paths.state));
  await assert.rejects(readPrivateFile(paths.state, MAX), REFUSED);
  await finishPrivatePublication(paths, lock);
  assert.equal(await readPrivateFile(paths.state, MAX), TEXT);
  assert.deepEqual(await names(), [NAME, other.slice(-(NAME.length + 41))]);
});

void test('a journal with one name, or none, is left as it is', async (t) => {
  const { paths, lock, names } = await journal(t);
  await finishPrivatePublication(paths, lock);
  assert.deepEqual(await names(), [NAME]);
  await rm(paths.state);
  await finishPrivatePublication(paths, lock);
  assert.deepEqual(await names(), []);
});

void test('a second name that is not the temporary name of the journal stays refused', async (t) => {
  for (const name of [
    'copy.json',
    `${NAME}.tmp`,
    `${NAME}.0123456789abcdef.tmp`,
    `${NAME}.old.${privateTemporaryPath('')}`,
    `other.json${privateTemporaryPath('')}`,
  ]) {
    const rig = await journal(t);
    await link(rig.paths.state, join(rig.paths.directory, name));
    await staysRefused(rig);
  }
});

void test('a second name in another folder stays refused', async (t) => {
  const rig = await journal(t);
  await link(rig.paths.state, privateTemporaryPath(join(rig.root, NAME)));
  await staysRefused(rig);
});

void test('a temporary name with another inode stays refused', async (t) => {
  const rig = await journal(t);
  await link(rig.paths.state, join(rig.root, 'elsewhere.json'));
  await copyFile(rig.paths.state, privateTemporaryPath(rig.paths.state));
  await staysRefused(rig);
});

void test('a temporary name with another inode and its own second name stays refused', async (t) => {
  const rig = await journal(t);
  const other = privateTemporaryPath(rig.paths.state);
  await link(rig.paths.state, join(rig.root, 'elsewhere.json'));
  await copyFile(rig.paths.state, other);
  await link(other, join(rig.root, 'other.json'));
  await staysRefused(rig);
});

void test('a journal with three names stays refused', async (t) => {
  const rig = await journal(t);
  await link(rig.paths.state, privateTemporaryPath(rig.paths.state));
  await link(rig.paths.state, privateTemporaryPath(rig.paths.state));
  await staysRefused(rig);
});

void test('a symlink as the temporary name or as the journal stays refused', async (t) => {
  const temporary = await journal(t);
  await link(temporary.paths.state, join(temporary.root, 'elsewhere.json'));
  await symlink(
    temporary.paths.state,
    privateTemporaryPath(temporary.paths.state),
  );
  await staysRefused(temporary);
  const state = await journal(t);
  const target = privateTemporaryPath(state.paths.state);
  await rename(state.paths.state, target);
  await link(target, join(state.root, 'elsewhere.json'));
  await symlink(target, state.paths.state);
  await staysRefused(state);
});

void test('nothing is removed without the lock', async (t) => {
  const { root, paths, names } = await journal(t);
  await link(paths.state, privateTemporaryPath(paths.state));
  const before = await names();
  const lost = await acquireProcessLock(join(root, 'lost.lock'));
  await lost.release();
  await assert.rejects(finishPrivatePublication(paths, lost), REFUSED);
  assert.deepEqual(await names(), before);
});

void test('a temporary name replaced just before the removal is kept', async (t) => {
  const { root, paths, lock, names } = await journal(t);
  const temporary = privateTemporaryPath(paths.state);
  await link(paths.state, temporary);
  const before = await names();
  const verify = async () => {
    await rename(temporary, join(root, 'elsewhere.json'));
    await copyFile(paths.state, temporary);
  };
  await finishPrivatePublication(paths, { ...lock, verify });
  assert.deepEqual(await names(), before);
  await assert.rejects(readPrivateFile(paths.state, MAX), REFUSED);
});

void test(
  'a removal that fails refuses the journal and keeps both names',
  { skip: process.platform === 'win32' || process.getuid?.() === 0 },
  async (t) => {
    const { paths, lock, names } = await journal(t);
    await link(paths.state, privateTemporaryPath(paths.state));
    const before = await names();
    const verify = () => chmod(paths.directory, 0o500);
    await assert.rejects(
      finishPrivatePublication(paths, { ...lock, verify }),
      REFUSED,
    );
    await chmod(paths.directory, FILE_MODES.privateDirectory);
    assert.deepEqual(await names(), before);
    await assert.rejects(readPrivateFile(paths.state, MAX), REFUSED);
  },
);
