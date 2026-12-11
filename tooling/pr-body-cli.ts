import { prBodyIssues } from './pr-body';

const body = process.env.PR_BODY;
const base = process.env.PR_BASE;

if (body === undefined) {
  console.error(
    'PR_BODY is not set; the workflow passes the pull request body.',
  );
  process.exitCode = 1;
} else {
  const issues = prBodyIssues(body, base);
  if (issues.length > 0) {
    for (const issue of issues) console.error(issue);
    process.exitCode = 1;
  } else {
    console.log('PR body carries issue linkage.');
  }
}
