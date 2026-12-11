const CLOSING_ISSUE = /\b(?:Closes|Fixes|Resolves)\s+#\d+\b/i;
const PARTIAL_ISSUE = /\bPart of\s+#\d+\b/i;
const NO_ISSUE =
  /^no (?:open |tracking )?issue (?:exists|tracks this work)\b[^#\n]*$/i;
const LIST_MARKER = /^\s*[-*]\s*(?:\[[ xX]\]\s*)?/;

export const PR_BODY_ISSUE_HINT =
  'PR body lacks issue linkage: add `Closes #N` for the issue this PR completes, `Part of #N` for one part of a larger issue, or a line stating that no issue exists.';

export function prBodyIssues(body: string, base?: string): string[] {
  if (base === 'main') return [];
  const entries = body.split('\n').map((line) => line.replace(LIST_MARKER, ''));
  const text = entries.join('\n');
  if (CLOSING_ISSUE.test(text) || PARTIAL_ISSUE.test(text)) return [];
  if (entries.some((line) => NO_ISSUE.test(line))) return [];
  return [PR_BODY_ISSUE_HINT];
}
