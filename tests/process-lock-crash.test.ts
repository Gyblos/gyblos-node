import assert from 'node:assert/strict';
import { readdir, readFile, stat } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { PRIVATE_FILE_CODES, PROCESS_LOCK } from '@gyblos/runtime/constants';
import {
  acquireProcessLock,
  processLockBlocked,
  readPrivateFile,
} from '@gyblos/runtime/private-file';

import { eachCut, support, withHome } from './support/cut-process';
import { deadOwner, leaveLock, leaveOldLock } from './support/left-lock';
import {
  LOCK_HOLDERS,
  lockFiles,
  type LockHolder,
} from './support/lock-holders';
import { lockTurns } from './support/lock-turns';

const refused = { code: PRIVATE_FILE_CODES.UNAVAILABLE };
const GUARD = PROCESS_LOCK.guardSuffix;
const between = (first: number, last: number) =>
  Array.from({ length: last - first + 1 }, (_, index) => first + index);
const SEEDS = [...between(1, 40), ...between(150, 159), ...between(231, 240)];

const withLock = (run: (path: string) => Promise<void>) =>
  withHome((home) => run(lockFiles.plain(home)));

async function noEmptyLock(path: string) {
  for (const name of [path, path + GUARD]) {
    const text = await readFile(name, 'utf8').catch(() => undefined);
    if (text !== undefined) assert.notEqual(text, '', `${name} was left empty`);
  }
}

const everyCut = (
  holder: LockHolder,
  prepare: (path: string) => Promise<void> = async () => {},
) =>
  eachCut(holder, {
    prepare: (home) => prepare(lockFiles[holder](home)),
    check: async (home, step) => {
      const path = lockFiles[holder](home);
      await noEmptyLock(path);
      assert.equal(await processLockBlocked(path), false);
      await assert.doesNotReject(
        async () => (await LOCK_HOLDERS[holder](home))(),
        `a process killed at step ${step} blocks the next one`,
      );
    },
  });

void test('a process killed at any step of taking a new lock never blocks the next one', () =>
  everyCut('plain'));

void test('a process killed at any step of replacing a dead lock never blocks the next one', () => {
  const owner = deadOwner();
  return everyCut('plain', (path) => leaveLock(path, owner));
});

void test('a buyer killed at any step of a seller check, its lock held or not, never blocks the next check', () =>
  everyCut('identity'));

void test('a seller killed at any step of reserving a record number never blocks the next one', () =>
  everyCut('sequence'));

for (const links of [true, false])
  void test(`processes interleaved at every file operation never share a lock, ${links ? 'with' : 'without'} hard links`, async () => {
    const owner = deadOwner();
    const contenders = await lockTurns(3, links);
    try {
      for (const seed of SEEDS)
        await withLock(async (path) => {
          await leaveLock(path, owner);
          if (seed % 2) await leaveLock(path + GUARD, owner);
          const killed = seed % 10 === 0;
          const { most, acquired, lost } = await contenders.round(path, seed, {
            attempts: 3,
            ...(killed ? { killAt: seed / 2 } : {}),
          });
          assert.ok(most <= 1, `seed ${seed}: ${most} held the lock at once`);
          assert.equal(lost, 0, `seed ${seed}: a held lock was replaced`);
          assert.ok(killed || acquired, `seed ${seed}: nobody got the lock`);
        });
    } finally {
      await contenders.close();
    }
  });

void test('an empty lock an earlier version left is discarded once no process has it open', () =>
  withLock(async (path) => {
    await leaveOldLock(path);
    assert.equal(await processLockBlocked(path), false);
    const lock = await acquireProcessLock(path);
    await lock.verify();
    assert.match((await readPrivateFile(path, 1024))!, /"pid"/);
    await lock.release();
    assert.deepEqual(await readdir(join(path, '..')), []);
  }));

void test('an old empty lock that a process still has open is never discarded', () =>
  withLock(async (path) => {
    await leaveOldLock(path);
    const before = await stat(path);
    const child = support('process-lock-open.ts', path);
    try {
      await new Promise((resolve) => child.stdout.once('data', resolve));
      assert.equal(await processLockBlocked(path), true);
      await assert.rejects(acquireProcessLock(path), refused);
      assert.equal((await stat(path)).ino, before.ino);
    } finally {
      const closed = new Promise((resolve) => child.once('close', resolve));
      child.stdin.end();
      await closed;
    }
    await (await acquireProcessLock(path)).release();
  }));

void test('a recent empty lock is refused: its owner may still be writing it', () =>
  withLock(async (path) => {
    await leaveLock(path, '');
    assert.equal(await processLockBlocked(path), true);
    await assert.rejects(acquireProcessLock(path), refused);
    assert.equal(await readFile(path, 'utf8'), '');
  }));

void test('a takeover guard is replaced only when nobody can be using it', () =>
  withLock(async (path) => {
    const owner = deadOwner();
    for (const abandoned of [
      () => leaveOldLock(path + GUARD),
      () => leaveLock(path + GUARD, owner),
    ]) {
      await leaveLock(path, owner);
      await abandoned();
      await (await acquireProcessLock(path)).release();
      assert.deepEqual(await readdir(join(path, '..')), []);
    }
    for (const live of [
      JSON.stringify({ pid: process.ppid, host: hostname() }),
      JSON.stringify({ pid: process.ppid, host: 'another-host' }),
      'not an owner',
    ]) {
      await leaveLock(path, owner);
      await leaveOldLock(path + GUARD, live);
      await assert.rejects(acquireProcessLock(path), refused);
      assert.equal(await readFile(path + GUARD, 'utf8'), live);
      assert.equal(await readFile(path, 'utf8'), owner);
    }
  }));
