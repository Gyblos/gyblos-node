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

const mac = process.platform === 'darwin';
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
    const known = owner.machine !== undefined && owner.boot !== undefined;
    assert.equal(known, mac || owner.machine !== undefined);
    assert.equal(await recovered(path, { ...left, boot: 'earlier' }), known);
  }));

void test('a lock of another computer is never recovered', () =>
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

void test('only a hardware identity stands in for the name, and only a known computer restarts', () => {
  const here = { host: 'a', machine: 'm', boot: 'b', hardware: true };
  const linux = { ...here, hardware: false };
  assert.equal(samePlace({ host: 'z', machine: 'm' }, here), true);
  assert.equal(samePlace({ host: 'z', machine: 'm' }, linux), false);
  assert.equal(samePlace({ host: 'z' }, { host: 'a', hardware: true }), false);
  assert.equal(samePlace({ host: 'a' }, linux), true);
  assert.equal(
    restartedSince({ host: 'a', machine: 'm', boot: 'c' }, linux),
    true,
  );
  assert.equal(
    restartedSince({ host: 'a', machine: 'm', boot: 'b' }, linux),
    false,
  );
  assert.equal(
    restartedSince({ host: 'a', machine: 'n', boot: 'c' }, linux),
    false,
  );
  assert.equal(restartedSince({ host: 'a', boot: 'c' }, linux), false);
  assert.equal(restartedSince({ host: 'a', machine: 'm' }, linux), false);
});

void test('the computer is read without keeping its identity, and a failed read records nothing', async () => {
  const uuid = '01234567-89AB-CDEF-0123-456789ABCDEF';
  const read = async (path: string) => {
    if (path === '/etc/machine-id') return 'c0ffee\n';
    return 'linux-boot\n';
  };
  const run = async (file: string) =>
    file.endsWith('ioreg') ? `  "IOPlatformUUID" = "${uuid}"\n` : 'mac-boot\n';
  const macPlace = await lockPlace({ platform: 'darwin', run, read });
  assert.equal(macPlace.hardware, true);
  assert.equal(macPlace.boot, 'mac-boot');
  assert.match(macPlace.machine ?? '', /^[0-9a-f]{64}$/);
  const linuxPlace = await lockPlace({ platform: 'linux', run, read });
  assert.equal(linuxPlace.hardware, false);
  assert.equal(linuxPlace.boot, 'linux-boot');
  assert.match(linuxPlace.machine ?? '', /^[0-9a-f]{64}$/);
  assert.notEqual(linuxPlace.machine, macPlace.machine);
  const failing = async () => Promise.reject(new Error('unavailable'));
  for (const platform of ['darwin', 'linux', 'win32'] as const)
    for (const tools of [
      { platform, run: failing, read: failing },
      { platform, run: async () => '', read: async () => '' },
    ]) {
      const place = await lockPlace(tools);
      assert.equal(place.machine, undefined);
      assert.equal(place.boot, undefined);
    }
});
