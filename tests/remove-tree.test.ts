import assert from 'node:assert/strict';
import test from 'node:test';

import { REMOVE_TREE, removeTree } from './support/remove-tree';

const NO_PAUSE = () => Promise.resolve();

function locked(code: string) {
  return Object.assign(new Error(`synthetic ${code}`), { code });
}

void test('a tree still locked after every attempt fails with its lock error, after a bounded number of top-level attempts', async () => {
  const calls: unknown[] = [];
  let pauses = 0;
  await assert.rejects(
    removeTree(
      '/synthetic/root',
      async (...args) => {
        calls.push(args[1]);
        throw locked('EBUSY');
      },
      async () => {
        pauses++;
      },
    ),
    { code: 'EBUSY' },
  );
  assert.equal(calls.length, REMOVE_TREE.attempts);
  assert.equal(pauses, REMOVE_TREE.attempts - 1);
  assert.deepEqual(calls[0], { recursive: true, force: true });
});

void test('a lock that clears lets a later attempt remove the tree', async () => {
  let calls = 0;
  await removeTree(
    '/synthetic/root',
    async () => {
      calls++;
      if (calls < 3) throw locked('EPERM');
    },
    NO_PAUSE,
  );
  assert.equal(calls, 3);
});

void test('a folder that still reports a deleted file retries like a lock', async () => {
  let calls = 0;
  await removeTree(
    '/synthetic/root',
    async () => {
      calls++;
      if (calls < 2) throw locked('ENOTEMPTY');
    },
    NO_PAUSE,
  );
  assert.equal(calls, 2);
});

void test('the next attempt waits until the pause ends', async () => {
  let calls = 0;
  let release!: () => void;
  const paused = new Promise<void>((resolve) => {
    release = resolve;
  });
  const removing = removeTree(
    '/synthetic/root',
    async () => {
      calls++;
      if (calls < 2) throw locked('EBUSY');
    },
    () => paused,
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 1);
  release();
  await removing;
  assert.equal(calls, 2);
});

void test('an error that is not a lock fails at once', async () => {
  let calls = 0;
  await assert.rejects(
    removeTree(
      '/synthetic/root',
      async () => {
        calls++;
        throw locked('EACCES');
      },
      NO_PAUSE,
    ),
    { code: 'EACCES' },
  );
  assert.equal(calls, 1);
});
