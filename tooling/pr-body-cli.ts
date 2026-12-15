import { execFileSync } from 'node:child_process';

import {
  prBodyIssues,
  requiresThreeReviews,
  reviewIssues,
} from './pr-body';

const DEFAULT_BASE = 'develop';

function split(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function changedFiles(base: string): string[] | undefined {
  const listed = process.env.PR_FILES;
  if (listed !== undefined) return split(listed);
  try {
    return split(
      execFileSync('git', ['diff', '--name-only', `origin/${base}...HEAD`], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }),
    );
  } catch {
    return undefined;
  }
}

function report(problems: string[]): void {
  for (const problem of problems) console.error(problem);
  process.exitCode = 1;
}

const body = process.env.PR_BODY;
const base = process.env.PR_BASE ?? DEFAULT_BASE;

if (body === undefined) {
  console.error(
    'PR_BODY is not set; the workflow passes the pull request body.',
  );
  process.exitCode = 1;
} else {
  const problems = prBodyIssues(body, process.env.PR_BASE);
  const files = changedFiles(base);
  if (files === undefined || files.length === 0) {
    report([
      `review depth: not run, so the review verdicts are unverified (no PR file list: set PR_FILES or fetch origin/${base} to diff against).`,
      ...problems,
    ]);
  } else {
    const three = requiresThreeReviews(files);
    problems.push(...reviewIssues(body, three));
    if (problems.length > 0) report(problems);
    else
      console.log(
        `PR body carries issue linkage and the ${three ? 'three' : 'one'} independent review verdict(s) these paths require.`,
      );
  }
}
