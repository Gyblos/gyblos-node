import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
} from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { PRIVATE_FILE_CODES, PROCESS_LOCK } from '@gyblos/runtime/constants';
import {
  acquireProcessLock,
  processLockBlocked,
  readPrivateFile,
} from '@gyblos/runtime/private-file';
import { WINDOWS } from '@gyblos/runtime/private-mode';

import { deadOwner, leaveLock, leaveOldLock } from './support/left-lock';
import {
  LOCK_HOLDERS,
  lockFiles,
  type LockHolder,
} from './support/lock-holders';

const refused = { code: PRIVATE_FILE_CODES.UNAVAILABLE };
const GUARD = PROCESS_LOCK.guardSuffix;
const MAX_STEPS = 60;
const WORKERS = 3;

async function withHome(run: (home: string) => Promise<void>) {
  const home = await realpath(
    await mkdtemp(join(tmpdir(), 'gyblos-lock-crash-')),
  );
  try {
    await run(home);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}
const withLock = (run: (path: string) => Promise<void>) =>
  withHome((home) => run(lockFiles.plain(home)));

const support = (name: string, ...input: string[]) =>
  spawn(
    process.execPath,
    ['--import', 'tsx', join(import.meta.dirname, 'support', name), ...input],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  );

function cutAt(holder: LockHolder, home: string, step: number) {
  return new Promise<boolean>((resolve, reject) => {
    const child = support('process-lock-cut.ts', holder, home, String(step));
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (signal === 'SIGKILL' || (WINDOWS && code === 1))
        resolve(output.trim() === 'held');
      else reject(new Error(`the cut process ended by itself at ${step}`));
    });
  });
}

async function noEmptyLock(path: string) {
  for (const name of [path, path + GUARD]) {
    const text = await readFile(name, 'utf8').catch(() => undefined);
    if (text !== undefined) assert.notEqual(text, '', `${name} was left empty`);
  }
}

async function everyCut(
  holder: LockHolder,
  prepare: (path: string) => Promise<void> = async () => {},
) {
  let finishedAt = MAX_STEPS;
  let next = 1;
  const worker = async () => {
    while (next < finishedAt) {
      const step = next;
      next += 1;
      await withHome(async (home) => {
        const path = lockFiles[holder](home);
        await prepare(path);
        if (await cutAt(holder, home, step))
          finishedAt = Math.min(finishedAt, step);
        await noEmptyLock(path);
        assert.equal(await processLockBlocked(path), false);
        await assert.doesNotReject(
          async () => (await LOCK_HOLDERS[holder](home))(),
          `a process killed at step ${step} blocks the next one`,
        );
      });
    }
  };
  await Promise.all(Array.from({ length: WORKERS }, worker));
  assert.ok(finishedAt > 1 && finishedAt < MAX_STEPS);
}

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
