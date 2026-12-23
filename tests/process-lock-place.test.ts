import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  lockPlace,
  restartedSince,
  samePlace,
} from '@gyblos/runtime/lock-place';
import {
  acquireProcessLock,
  ensurePrivateDirectory,
  PrivateFileError,
  processLockBlocked,
  processLockLiveOwner,
} from '@gyblos/runtime/private-file';

import { deadOwner, leaveLock } from './support/left-lock';

const mac = (await lockPlace()).machine !== undefined;
const dead = () => Number(JSON.parse(deadOwner()).pid);

async function withRecord(
  run: (path: string, owner: Record<string, unknown>) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-lock-place-'));
  try {
    await ensurePrivateDirectory(root);
    const path = join(root, 'ledger.lock');
    const lock = await acquireProcessLock(path);
    const owner = JSON.parse(await readFile(path, 'utf8'));
    await lock.release();
    await run(path, owner);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
async function recovered(path: string, owner: Record<string, unknown>) {
  await leaveLock(path, JSON.stringify(owner));
  const blocked = await processLockBlocked(path);
  const taken = await acquireProcessLock(path).then(
    async (lock) => {
      await lock.release();
      return true;
    },
    (error: unknown) => {
      assert.ok(error instanceof PrivateFileError);
      return false;
    },
  );
  assert.equal(blocked, !taken);
  await rm(path, { force: true });
  return taken;
}

void test('a Mac that changed its name recovers the lock of its own ended process', () =>
  withRecord(async (path, owner) => {
    const renamed = { ...owner, host: 'renamed.local' };
    assert.equal(await recovered(path, { ...renamed, pid: dead() }), mac);
    assert.equal(
      await recovered(path, { ...renamed, pid: process.ppid }),
      false,
    );
    await leaveLock(path, JSON.stringify({ ...renamed, pid: process.ppid }));
    assert.equal(
      (await processLockLiveOwner(path))?.pid,
      mac ? process.ppid : undefined,
    );
  }));

void test('a lock from before a restart is recovered when another process has its number', () =>
  withRecord(async (path, owner) => {
    const left = { ...owner, pid: process.ppid };
    assert.equal(await recovered(path, left), false);
    assert.equal(owner.machine !== undefined, mac);
    assert.equal(await recovered(path, { ...left, boot: 'earlier' }), mac);
  }));

void test('a lock of another computer is not recovered by its identifier or its boot session', () =>
  withRecord(async (path, owner) => {
    const other = { ...owner, machine: 'another', boot: 'another' };
    assert.equal(await recovered(path, { ...other, pid: process.ppid }), false);
    assert.equal(
      await recovered(path, { ...other, host: 'another-host', pid: dead() }),
      false,
    );
    assert.equal(
      await recovered(path, { pid: dead(), host: 'another-host' }),
      false,
    );
  }));

void test('two Macs with one name and one folder do not take the lock of each other', () =>
  withRecord(async (path, owner) => {
    const left = { ...owner, pid: dead() };
    const { machine: _machine, boot: _boot, ...unidentified } = left;
    assert.equal(await recovered(path, { ...left, machine: 'other' }), !mac);
    assert.equal(await recovered(path, left), true);
    assert.equal(await recovered(path, unidentified), true);
  }));

void test('a known identifier decides alone, and only a known computer restarts', () => {
  const here = { host: 'a', machine: 'm', boot: 'b' };
  assert.equal(samePlace({ host: 'a', machine: 'n' }, here), false);
  assert.equal(samePlace({ host: 'a' }, here), true);
  assert.equal(samePlace({ host: 'a', machine: null }, here), true);
  assert.equal(samePlace({ host: 'a', machine: 'n' }, { host: 'a' }), true);
  assert.equal(samePlace({ host: 'z', machine: 'm' }, here), true);
  assert.equal(samePlace({ host: 'z', machine: 'n' }, here), false);
  assert.equal(samePlace({ host: 'z' }, { host: 'a' }), false);
  assert.equal(samePlace({ host: 'a' }, { host: 'a' }), true);
  const earlier = { host: 'a', machine: 'm', boot: 'c' };
  assert.equal(restartedSince(earlier, here), true);
  assert.equal(restartedSince({ ...earlier, boot: 'b' }, here), false);
  assert.equal(restartedSince({ ...earlier, machine: 'n' }, here), false);
  assert.equal(restartedSince({ host: 'a', boot: 'c' }, here), false);
  assert.equal(restartedSince({ host: 'a', machine: 'm' }, here), false);
  assert.equal(restartedSince(earlier, { host: 'a', machine: 'm' }), false);
});

const UUID = '01234567-89AB-CDEF-0123-456789ABCDEF';
const answers =
  (kernel: string, uuid = UUID) =>
  async (file: string) =>
    file.endsWith('ioreg') ? `  "IOPlatformUUID" = "${uuid}"\n` : kernel;

void test('a physical Mac is known by a digest of its identifier and by its boot session', async () => {
  const place = await lockPlace({
    platform: 'darwin',
    run: answers('0\nboot\n'),
  });
  assert.deepEqual(Object.keys(place).sort(), ['boot', 'machine']);
  assert.equal(place.boot, 'boot');
  assert.match(place.machine ?? '', /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(place).includes(UUID));
});

void test('a virtual Mac, whose copies share the identifier, records no computer', async () => {
  for (const kernel of ['1\nboot\n', 'boot\n', '\nboot\n', ''])
    assert.deepEqual(
      await lockPlace({ platform: 'darwin', run: answers(kernel) }),
      {},
      JSON.stringify(kernel),
    );
});

void test('a computer that cannot be told apart records nothing', async () => {
  const empty = UUID.replaceAll(/[0-9A-F]/g, '0');
  const failing = async () => Promise.reject(new Error('unavailable'));
  for (const tools of [
    { platform: 'darwin', run: failing },
    { platform: 'darwin', run: answers('0\nboot\n', empty) },
    { platform: 'darwin', run: answers('0\nboot\n', '') },
    { platform: 'linux', run: answers('0\nboot\n') },
    { platform: 'win32', run: answers('0\nboot\n') },
  ] as const)
    assert.deepEqual(await lockPlace(tools), {});
});
