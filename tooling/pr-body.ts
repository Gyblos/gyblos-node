const CLOSING_ISSUE =
  /\b(?:Closes|Fixes|Resolves)\s+(?:<?https?:\/\/[^\s>]+>?|(?:[\w.-]+\/[\w.-]+)?#\d+)\b/i;
const PARTIAL_ISSUE = /\bPart of\s+(?:[\w.-]+\/[\w.-]+)?#\d+\b/i;
const NO_ISSUE =
  /(?:^|[.!?]\s+)no (?:matching |open |github |tracking )*issue (?:exists|was found|tracks this work)\b/i;
const LIST_MARKER = /^\s*[-*]\s*(?:\[[ xX]\]\s*)?/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
export const RELEASE_BASE = 'main';

export const PR_BODY_ISSUE_HINT =
  'PR body lacks issue linkage: add `Closes #N` for the issue this PR completes, `Part of #N` for one part of a larger issue, or a line stating that no issue exists.';

export function withoutExamples(body: string): string[] {
  const lines: string[] = [];
  let fence: string | undefined;
  for (const line of body.split('\n')) {
    const opening = FENCE.exec(line);
    if (opening) {
      const marker = opening[1] ?? '';
      if (fence === undefined) fence = marker;
      else if (marker.length >= fence.length && marker[0] === fence[0])
        fence = undefined;
      continue;
    }
    if (fence !== undefined) continue;
    lines.push(line);
  }
  return lines
    .join('\n')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .split('\n');
}

export function prBodyIssues(body: string, base?: string): string[] {
  if (base === RELEASE_BASE) return [];
  const entries = withoutExamples(body).map((line) =>
    line.replace(LIST_MARKER, ''),
  );
  const text = entries.join('\n');
  if (CLOSING_ISSUE.test(text) || PARTIAL_ISSUE.test(text)) return [];
  if (entries.some((line) => NO_ISSUE.test(line))) return [];
  return [PR_BODY_ISSUE_HINT];
}
