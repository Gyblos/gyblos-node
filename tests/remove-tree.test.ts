import assert from 'node:assert/strict';
import test from 'node:test';

import { REMOVE_TREE, removeTree } from './support/remove-tree';

function locked(code: string) {
  return Object.assign(new Error(`synthetic ${code}`), { code });
}

void test('a tree still locked after every attempt fails with its lock error, after a bounded number of top-level attempts', async () => {
  const calls: unknown[] = [];
  await assert.rejects(
    removeTree('/synthetic/root', async (...args) => {
      calls.push(args[1]);
      throw locked('EBUSY');
    }),
    { code: 'EBUSY' },
  );
  assert.equal(calls.length, REMOVE_TREE.attempts);
  assert.deepEqual(calls[0], { recursive: true, force: true });
});

void test('a lock that clears lets a later attempt remove the tree', async () => {
  let calls = 0;
  await removeTree('/synthetic/root', async () => {
    calls++;
    if (calls < 3) throw locked('EPERM');
  });
  assert.equal(calls, 3);
});

void test('a folder that still reports a deleted file retries like a lock', async () => {
  let calls = 0;
  await removeTree('/synthetic/root', async () => {
    calls++;
    if (calls < 2) throw locked('ENOTEMPTY');
  });
  assert.equal(calls, 2);
});

void test('an error that is not a lock fails at once', async () => {
  let calls = 0;
  await assert.rejects(
    removeTree('/synthetic/root', async () => {
      calls++;
      throw locked('EACCES');
    }),
    { code: 'EACCES' },
  );
  assert.equal(calls, 1);
});
