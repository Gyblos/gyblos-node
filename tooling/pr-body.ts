const CLOSING_ISSUE =
  /\b(?:Closes|Fixes|Resolves)\s+(?:<?https?:\/\/[^\s>]+>?|(?:[\w.-]+\/[\w.-]+)?#\d+)\b/i;
const PARTIAL_ISSUE = /\bPart of\s+(?:[\w.-]+\/[\w.-]+)?#\d+\b/i;
const NO_ISSUE =
  /(?:^|[.!?]\s+)no (?:matching |open |github |tracking )*issue (?:exists|was found|tracks this work)\b/i;
const LIST_MARKER = /^\s*[-*]\s*(?:\[[ xX]\]\s*)?/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const REVIEW_LINE =
  /^(structure|behaviou?r equivalence|behaviou?r|security|review)(?: reviewer)?\s*:\s*(ready|changes requested)\s+at\s+([0-9a-f]{7,40})\b/i;
const PAYMENT_PATH = /^packages\/(?:payments-[^/]+|protocol)\//;
const THREE_REVIEW_FOCI = ['structure', 'behavior equivalence', 'security'];

export const PR_BODY_ISSUE_HINT =
  'PR body lacks issue linkage: add `Closes #N` for the issue this PR completes, `Part of #N` for one part of a larger issue, or a line stating that no issue exists.';

export const PR_REVIEW_HINT =
  'PR body records no independent review verdict: add "- Review: ready at <head sha>" once a reviewer has read the final head.';

export const PR_REVIEW_THREE_HINT =
  'PR body records no independent review verdicts: the PR touches packages/payments-* or packages/protocol, so add "- Structure: ready at <head sha>", "- Behavior equivalence: ready at <head sha>" and "- Security: ready at <head sha>".';

const FOCUS_LABEL = new Map([
  ['structure', 'Structure'],
  ['behavior equivalence', 'Behavior equivalence'],
  ['security', 'Security'],
]);

function withoutExamples(body: string): string[] {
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

function focusOf(label: string): string {
  const key = label.toLowerCase();
  if (key.startsWith('structure')) return 'structure';
  if (key.startsWith('behav')) return 'behavior equivalence';
  if (key.startsWith('security')) return 'security';
  return 'review';
}

export interface ReviewVerdict {
  focus: string;
  verdict: string;
  sha: string;
}

export function reviewVerdicts(body: string): ReviewVerdict[] {
  const verdicts: ReviewVerdict[] = [];
  for (const line of withoutExamples(body)) {
    const match = REVIEW_LINE.exec(line.replace(LIST_MARKER, ''));
    if (!match) continue;
    verdicts.push({
      focus: focusOf(match[1] ?? ''),
      verdict: (match[2] ?? '').toLowerCase(),
      sha: match[3] ?? '',
    });
  }
  return verdicts;
}

export function requiresThreeReviews(paths: readonly string[]): boolean {
  return paths.some((path) => PAYMENT_PATH.test(path));
}

export function reviewIssues(body: string, three: boolean): string[] {
  const verdicts = reviewVerdicts(body);
  if (verdicts.length === 0)
    return [three ? PR_REVIEW_THREE_HINT : PR_REVIEW_HINT];
  const issues = three
    ? THREE_REVIEW_FOCI.filter(
        (focus) => !verdicts.some((verdict) => verdict.focus === focus),
      ).map(
        (focus) =>
          `PR body lacks the ${focus} review verdict these paths require: add "- ${FOCUS_LABEL.get(focus) ?? focus}: ready at <head sha>".`,
      )
    : [];
  for (const verdict of verdicts)
    if (verdict.verdict === 'changes requested')
      issues.push(
        `the ${verdict.focus} review verdict is "changes requested" at ${verdict.sha}: record "ready" from that reviewer once its findings are fixed on the final head.`,
      );
  return issues;
}

export function prBodyIssues(body: string, base?: string): string[] {
  if (base === 'main') return [];
  const entries = withoutExamples(body).map((line) =>
    line.replace(LIST_MARKER, ''),
  );
  const text = entries.join('\n');
  if (CLOSING_ISSUE.test(text) || PARTIAL_ISSUE.test(text)) return [];
  if (entries.some((line) => NO_ISSUE.test(line))) return [];
  return [PR_BODY_ISSUE_HINT];
}
