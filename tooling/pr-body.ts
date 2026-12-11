const CLOSING_ISSUE = /\b(?:Closes|Fixes|Resolves)\s+#\d+\b/i;
const PARTIAL_ISSUE = /\bPart of\s+#\d+\b/i;
const NO_ISSUE =
  /^\s*[-*]?\s*no (?:open |tracking )?issue(?: exists| tracks this work)?\b[^#\n]*$/i;
const TEMPLATE_LINE = /^\s*[-*]\s*\[[ xX]\]/;

export const PR_BODY_ISSUE_HINT =
  'PR body lacks issue linkage: add `Closes #N` for the issue this PR completes, `Part of #N` for one part of a larger issue, or a line stating that no issue exists.';

export function prBodyIssues(body: string): string[] {
  const lines = body.split('\n').filter((line) => !TEMPLATE_LINE.test(line));
  const text = lines.join('\n');
  if (CLOSING_ISSUE.test(text) || PARTIAL_ISSUE.test(text)) return [];
  if (lines.some((line) => NO_ISSUE.test(line))) return [];
  return [PR_BODY_ISSUE_HINT];
}
