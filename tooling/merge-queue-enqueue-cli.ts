import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { isRecord } from './boundaries/graph';
import {
  ENQUEUE_MUTATION,
  headMatches,
  parseEnqueueArgs,
  queuedState,
} from './merge-queue-enqueue';

const REPO = 'Gyblos/gyblos-node';
const MAX_OUTPUT_BYTES = 1_048_576;
const run = promisify(execFile);

async function gh(args: string[]): Promise<unknown> {
  const { stdout } = await run('gh', args, { maxBuffer: MAX_OUTPUT_BYTES });
  return JSON.parse(stdout);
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
  if (
    !isRecord(view) ||
    typeof view.id !== 'string' ||
    typeof view.headRefOid !== 'string'
  ) {
    throw new Error(`#${pr}: GitHub returned no pull request id and head`);
  }
  if (!headMatches(head, view.headRefOid)) {
    throw new Error(
      `#${pr} is at ${view.headRefOid}, not ${head}: the head moved; re-read its checks`,
    );
  }
  const response = await gh([
    'api',
    'graphql',
    '-f',
    `query=${ENQUEUE_MUTATION}`,
    '-f',
    `id=${view.id}`,
    '-f',
    `head=${head}`,
  ]);
  const entry = queuedState(response);
  process.stdout.write(`#${pr} ${entry.state} at position ${entry.position}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
