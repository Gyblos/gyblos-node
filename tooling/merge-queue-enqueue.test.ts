import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ENQUEUE_MUTATION,
  headMatches,
  parseEnqueueArgs,
  queuedState,
} from './merge-queue-enqueue';

const HEAD = '0123456789abcdef0123456789abcdef01234567';

void test('merge queue enqueue: takes a pull request number and a full head sha', () => {
  assert.deepEqual(parseEnqueueArgs(['1542', HEAD]), { pr: 1542, head: HEAD });
});

void test('merge queue enqueue: refuses a missing, short, non-hex or non-numeric argument', () => {
  assert.throws(() => parseEnqueueArgs(['1542']));
  assert.throws(() => parseEnqueueArgs(['1542', HEAD.slice(0, 7)]));
  assert.throws(() => parseEnqueueArgs(['1542', 'z'.repeat(40)]));
  assert.throws(() => parseEnqueueArgs(['pr', HEAD]));
});

void test('merge queue enqueue: the mutation pins the head and never touches auto-merge', () => {
  assert.match(ENQUEUE_MUTATION, /enqueuePullRequest/);
  assert.match(ENQUEUE_MUTATION, /expectedHeadOid/);
  assert.doesNotMatch(ENQUEUE_MUTATION, /auto/i);
});

void test('merge queue enqueue: compares the reviewed head with the PR head ignoring case', () => {
  assert.equal(headMatches(HEAD, HEAD.toUpperCase()), true);
  assert.equal(headMatches(HEAD, 'f'.repeat(40)), false);
});

void test('merge queue enqueue: reads the queued state from the mutation response', () => {
  assert.deepEqual(
    queuedState({
      data: {
        enqueuePullRequest: {
          mergeQueueEntry: { state: 'QUEUED', position: 1 },
        },
      },
    }),
    { state: 'QUEUED', position: 1 },
  );
  assert.throws(() => queuedState({ data: {} }));
});
