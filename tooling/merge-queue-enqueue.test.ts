import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ENQUEUE_MUTATION,
  headMatches,
  parseEnqueueArgs,
  pullRequestForHead,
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
  assert.deepEqual(queuedState(queuedResponse(HEAD), HEAD), {
    state: 'QUEUED',
    position: 1,
  });
  assert.throws(() => queuedState({ data: {} }, HEAD));
});

void test('merge queue enqueue: returns the node id only when the pull request is at the reviewed head', () => {
  assert.equal(
    pullRequestForHead({ id: 'PR_1', headRefOid: HEAD }, 1542, HEAD),
    'PR_1',
  );
  assert.equal(
    pullRequestForHead(
      { id: 'PR_1', headRefOid: HEAD.toUpperCase() },
      1542,
      HEAD,
    ),
    'PR_1',
  );
});

void test('merge queue enqueue: refuses a pull request whose head moved after the review', () => {
  assert.throws(
    () =>
      pullRequestForHead(
        { id: 'PR_1', headRefOid: 'f'.repeat(40) },
        1542,
        HEAD,
      ),
    /head moved/,
  );
});

void test('merge queue enqueue: refuses a pull request view without an id or a head', () => {
  assert.throws(() => pullRequestForHead({ headRefOid: HEAD }, 1542, HEAD));
});

void test('merge queue enqueue: refuses an entry that was queued at another head', () => {
  assert.throws(
    () => queuedState(queuedResponse('f'.repeat(40)), HEAD),
    /queued at/,
  );
});

function queuedResponse(oid: string): unknown {
  return {
    data: {
      enqueuePullRequest: {
        mergeQueueEntry: {
          state: 'QUEUED',
          position: 1,
          headCommit: { oid },
        },
      },
    },
  };
}
