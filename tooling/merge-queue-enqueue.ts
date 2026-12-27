import { isRecord } from './boundaries/graph';

export const ENQUEUE_MUTATION = `mutation($id: ID!, $head: GitObjectID!) {
  enqueuePullRequest(input: { pullRequestId: $id, expectedHeadOid: $head }) {
    mergeQueueEntry { state position pullRequest { headRefOid } }
  }
}`;

const PR_NUMBER = /^[1-9][0-9]*$/;
const FULL_SHA = /^[0-9a-f]{40}$/;
const QUEUE_STATES = [
  'QUEUED',
  'AWAITING_CHECKS',
  'MERGEABLE',
  'UNMERGEABLE',
  'LOCKED',
] as const;

export type QueueState = (typeof QUEUE_STATES)[number];

function isQueueState(value: string): value is QueueState {
  return QUEUE_STATES.some((state) => state === value);
}

export interface EnqueueArgs {
  pr: number;
  head: string;
}

export interface QueuedState {
  state: QueueState;
  position: number;
}

export function parseEnqueueArgs(argv: readonly string[]): EnqueueArgs {
  const [pr, head, ...rest] = argv;
  if (pr === undefined || head === undefined || rest.length > 0) {
    throw new Error(
      'usage: pnpm merge-queue:enqueue <pr-number> <40-char head sha>',
    );
  }
  if (!PR_NUMBER.test(pr)) {
    throw new Error(`not a pull request number: ${pr}`);
  }
  if (!FULL_SHA.test(head)) {
    throw new Error(
      `the head must be a full lowercase 40-character sha: ${head}`,
    );
  }
  return { pr: Number(pr), head };
}

export function headMatches(expected: string, actual: string): boolean {
  return expected.toLowerCase() === actual.toLowerCase();
}

export function pullRequestForHead(
  view: unknown,
  pr: number,
  head: string,
): string {
  const id = isRecord(view) ? view.id : undefined;
  const current = isRecord(view) ? view.headRefOid : undefined;
  if (typeof id !== 'string' || typeof current !== 'string') {
    throw new Error(`#${pr}: GitHub returned no pull request id and head`);
  }
  if (!FULL_SHA.test(current.toLowerCase())) {
    throw new Error(`#${pr}: GitHub returned a head that is not a full sha`);
  }
  if (!headMatches(head, current)) {
    throw new Error(
      `#${pr} is at ${current}, not ${head}: the head moved; re-read its checks`,
    );
  }
  return id;
}

export function enqueueFailureMessage(
  pr: number,
  head: string,
  cause: string,
): string {
  return `#${pr}: the enqueue request failed (${cause}) and may have queued the pull request: check the merge queue before retrying, and remove the entry unless it is at ${head}`;
}

const GH_COMMAND_WORDS = 2;

export function ghCommand(args: readonly string[]): string {
  return `gh ${args.slice(0, GH_COMMAND_WORDS).join(' ')}`;
}

export function ghFailureText(
  args: readonly string[],
  failure: unknown,
): string {
  const code =
    isRecord(failure) && typeof failure.code === 'number'
      ? failure.code
      : 'unknown';
  return `${ghCommand(args)} failed with exit code ${code}`;
}

export function queuedState(response: unknown, head: string): QueuedState {
  const data = isRecord(response) ? response.data : undefined;
  const payload = isRecord(data) ? data.enqueuePullRequest : undefined;
  const entry = isRecord(payload) ? payload.mergeQueueEntry : undefined;
  if (
    !isRecord(entry) ||
    typeof entry.state !== 'string' ||
    typeof entry.position !== 'number'
  ) {
    throw new Error(
      'the response has no queued merge entry: check the merge queue before retrying',
    );
  }
  if (!isQueueState(entry.state)) {
    throw new Error(
      'the queue returned an entry state that is not recognized: check the merge queue before retrying',
    );
  }
  const pullRequest = isRecord(entry.pullRequest)
    ? entry.pullRequest
    : undefined;
  const queuedHead = isRecord(pullRequest) ? pullRequest.headRefOid : undefined;
  if (
    typeof queuedHead !== 'string' ||
    !FULL_SHA.test(queuedHead.toLowerCase())
  ) {
    throw new Error(
      `the queue could not confirm the head of the entry: check the merge queue before retrying, and remove the entry unless it is at ${head}`,
    );
  }
  if (!headMatches(head, queuedHead)) {
    throw new Error(
      `the entry is queued for ${queuedHead}, not ${head}: remove that entry from the queue`,
    );
  }
  return { state: entry.state, position: entry.position };
}
