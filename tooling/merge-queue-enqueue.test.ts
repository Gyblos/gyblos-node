import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ENQUEUE_MUTATION,
  enqueueFailureMessage,
  ghFailureText,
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

void test('merge queue enqueue: reads the queued state when the entry is for the reviewed pull request head', () => {
  assert.deepEqual(queuedState(queuedResponse(HEAD, 'a'.repeat(40)), HEAD), {
    state: 'QUEUED',
    position: 1,
  });
});

void test('merge queue enqueue: ignores the merge-group commit of the queued entry', () => {
  assert.equal(
    queuedState(queuedResponse(HEAD, 'a'.repeat(40)), HEAD).state,
    'QUEUED',
  );
  assert.equal(queuedState(queuedResponse(HEAD, HEAD), HEAD).state, 'QUEUED');
});

void test('merge queue enqueue: says the queue must be checked when the response has no entry', () => {
  assert.throws(() => queuedState({ data: {} }, HEAD), /check the merge queue/);
});

void test('merge queue enqueue: says the head is unconfirmed when the entry returns no pull request head', () => {
  const response = {
    data: {
      enqueuePullRequest: {
        mergeQueueEntry: { state: 'QUEUED', position: 1 },
      },
    },
  };
  assert.throws(() => queuedState(response, HEAD), /could not confirm/);
});

void test('merge queue enqueue: the mutation selects the pull request head of the entry', () => {
  assert.match(ENQUEUE_MUTATION, /pullRequest \{ headRefOid \}/);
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

void test('merge queue enqueue: refuses an entry whose pull request head is not the reviewed head', () => {
  assert.throws(
    () => queuedState(queuedResponse('f'.repeat(40), HEAD), HEAD),
    /queued for/,
  );
});

void test('merge queue enqueue: says the entry may be queued when the enqueue request itself fails', () => {
  const message = enqueueFailureMessage(1542, HEAD, 'GraphQL: rejected');
  assert.match(
    message,
    /^#1542: the enqueue request failed \(GraphQL: rejected\)/,
  );
  assert.match(message, /may have queued the pull request/);
  assert.match(message, /check the merge queue before retrying/);
  assert.match(message, new RegExp(`remove the entry unless it is at ${HEAD}`));
});

void test('merge queue enqueue: a failed gh call reports its command and exit code, never gh output', () => {
  const text = ghFailureText(['api', 'graphql', 'query=CANARY-query'], {
    code: 1,
    stderr: 'CANARY-stderr',
  });
  assert.equal(text, 'gh api graphql failed with exit code 1');
  assert.doesNotMatch(text, /CANARY/);
});

void test('merge queue enqueue: refuses a pull request head that is not a sha, without printing it', () => {
  const message = thrownMessage(() =>
    pullRequestForHead(
      { id: 'PR_1', headRefOid: 'CANARY-head-value' },
      1542,
      HEAD,
    ),
  );
  assert.match(message, /not a full sha/);
  assert.doesNotMatch(message, /CANARY/);
});

void test('merge queue enqueue: never prints the entry state the queue returns', () => {
  const response = {
    data: {
      enqueuePullRequest: {
        mergeQueueEntry: { state: 'CANARY-state', position: 1 },
      },
    },
  };
  const message = thrownMessage(() => queuedState(response, HEAD));
  assert.match(message, /not recognized/);
  assert.doesNotMatch(message, /CANARY/);
});

void test('merge queue enqueue: never prints a queued head that is not a sha', () => {
  const message = thrownMessage(() =>
    queuedState(queuedResponse('CANARY-queued-head', HEAD), HEAD),
  );
  assert.match(message, /could not confirm/);
  assert.doesNotMatch(message, /CANARY/);
});

void test('merge queue enqueue: refuses an entry state that is not a queue state, without printing it', () => {
  const message = thrownMessage(() =>
    queuedState(queuedResponse(HEAD, 'a'.repeat(40), 'CANARY-state'), HEAD),
  );
  assert.match(message, /not recognized/);
  assert.doesNotMatch(message, /CANARY/);
});

void test('merge queue enqueue: accepts a queue state name such as AWAITING_CHECKS', () => {
  assert.equal(
    queuedState(queuedResponse(HEAD, 'a'.repeat(40), 'AWAITING_CHECKS'), HEAD)
      .state,
    'AWAITING_CHECKS',
  );
});

void test('merge queue enqueue: refuses a state word that is not one of the queue states, even in capitals', () => {
  const message = thrownMessage(() =>
    queuedState(queuedResponse(HEAD, 'a'.repeat(40), 'CANARYSTATE'), HEAD),
  );
  assert.match(message, /not recognized/);
  assert.doesNotMatch(message, /CANARY/);
});

function thrownMessage(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return 'nothing was thrown';
}

function queuedResponse(
  pullRequestHead: string,
  mergeCommit: string,
  state = 'QUEUED',
): unknown {
  return {
    data: {
      enqueuePullRequest: {
        mergeQueueEntry: {
          state,
          position: 1,
          headCommit: { oid: mergeCommit },
          pullRequest: { headRefOid: pullRequestHead },
        },
      },
    },
  };
}
