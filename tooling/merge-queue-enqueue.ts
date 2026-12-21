import { isRecord } from './boundaries/graph';

export const ENQUEUE_MUTATION = `mutation($id: ID!, $head: GitObjectID!) {
  enqueuePullRequest(input: { pullRequestId: $id, expectedHeadOid: $head }) {
    mergeQueueEntry { state position }
  }
}`;

const PR_NUMBER = /^[1-9][0-9]*$/;
const FULL_SHA = /^[0-9a-f]{40}$/;

export interface EnqueueArgs {
  pr: number;
  head: string;
}

export interface QueuedState {
  state: string;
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

export function queuedState(response: unknown): QueuedState {
  const data = isRecord(response) ? response.data : undefined;
  const payload = isRecord(data) ? data.enqueuePullRequest : undefined;
  const entry = isRecord(payload) ? payload.mergeQueueEntry : undefined;
  if (
    !isRecord(entry) ||
    typeof entry.state !== 'string' ||
    typeof entry.position !== 'number'
  ) {
    throw new Error('the response has no queued merge entry');
  }
  return { state: entry.state, position: entry.position };
}
