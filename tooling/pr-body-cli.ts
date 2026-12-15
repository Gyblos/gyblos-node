import { execFileSync } from 'node:child_process';

import { prBodyIssues, requiresThreeReviews, reviewIssues } from './pr-body';

const DEFAULT_BASE = 'develop';
const HEAD_SHA = /^[0-9a-f]{7,40}$/i;
const SHORT_SHA = 7;

function listed(text: string, separator: string): string[] {
  return text
    .split(separator)
    .map((path) => path.trim())
    .filter((path) => path.length > 0);
}

function changedFiles(base: string): string[] | undefined {
  const fromEnvironment = process.env.PR_FILES;
  if (fromEnvironment !== undefined)
    return listed(fromEnvironment.replace(/\n/g, ' '), ' ');
  try {
    return listed(
      execFileSync(
        'git',
        [
          '-c',
          'core.quotePath=false',
          'diff',
          '--name-only',
          '--no-renames',
          '-z',
          `origin/${base}...HEAD`,
        ],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
      ),
      '\0',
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
const head = process.env.PR_HEAD ?? '';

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
      `review depth: not run, so the review verdicts are unverified (no changed-file list: set PR_FILES or fetch origin/${base} to diff against).`,
      ...problems,
    ]);
  } else if (!HEAD_SHA.test(head)) {
    report([
      'review depth: not run, so the review verdicts are unverified (PR_HEAD is not set; the workflow passes the pull request head sha).',
      ...problems,
    ]);
  } else {
    const three = requiresThreeReviews(files);
    problems.push(...reviewIssues(body, three, head));
    if (problems.length > 0) report(problems);
    else
      console.log(
        `PR body carries issue linkage and the ${three ? 'three' : 'one'} independent review verdict(s) these paths require on head ${head.slice(0, SHORT_SHA)}.`,
      );
  }
}
