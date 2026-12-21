import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import {
  ENQUEUE_MUTATION,
  enqueueFailureMessage,
  parseEnqueueArgs,
  pullRequestForHead,
  queuedState,
} from './merge-queue-enqueue';

const REPO = 'Gyblos/gyblos-node';
const MAX_OUTPUT_BYTES = 1_048_576;
const run = promisify(execFile);

async function gh(args: string[]): Promise<unknown> {
  const { stdout } = await run('gh', args, { maxBuffer: MAX_OUTPUT_BYTES });
  return JSON.parse(stdout);
}

function failureCause(error: unknown): string {
  if (error instanceof Error && 'stderr' in error) {
    const stderr = String(error.stderr).trim();
    if (stderr !== '') {
      return stderr;
    }
  }
  return error instanceof Error ? error.message : String(error);
}

async function enqueue(pr: number, id: string, head: string): Promise<unknown> {
  try {
    return await gh([
      'api',
      'graphql',
      '-f',
      `query=${ENQUEUE_MUTATION}`,
      '-f',
      `id=${id}`,
      '-f',
      `head=${head}`,
    ]);
  } catch (error) {
    throw new Error(enqueueFailureMessage(pr, head, failureCause(error)));
  }
}

async function main(): Promise<void> {
  const { pr, head } = parseEnqueueArgs(process.argv.slice(2));
  const view = await gh([
    'pr',
    'view',
    String(pr),
    '--repo',
    REPO,
    '--json',
    'id,headRefOid',
  ]);
  const id = pullRequestForHead(view, pr, head);
  const response = await enqueue(pr, id, head);
  const entry = queuedState(response, head);
  process.stdout.write(`#${pr} ${entry.state} at position ${entry.position}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
