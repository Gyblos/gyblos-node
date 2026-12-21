const CLOSING_ISSUE =
  /\b(?:Closes|Fixes|Resolves)\s+(?:<?https?:\/\/[^\s>]+>?|(?:[\w.-]+\/[\w.-]+)?#\d+)\b/i;
const PARTIAL_ISSUE = /\bPart of\s+(?:[\w.-]+\/[\w.-]+)?#\d+\b/i;
const NO_ISSUE =
  /(?:^|[.!?]\s+)no (?:matching |open |github |tracking )*issue (?:exists|was found|tracks this work)\b/i;
const LIST_MARKER = /^\s*(?:[-*]|\d+[.)])\s*(?:\[[ xX]\]\s*)?/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
export const RELEASE_BASE = 'main';
const FORMATTING = /[*`]/g;
const ESCAPE = /[.*+?^${}()|[\]\\]/g;
const PAYMENT_PATH = /^packages\/(?:payments-[^/]+|protocol)\//;

export const REVIEW_FOCUS = {
  STRUCTURE: 'structure',
  BEHAVIOR_EQUIVALENCE: 'behavior equivalence',
  SECURITY: 'security',
  SINGLE: 'review',
} as const;

type ReviewFocus = (typeof REVIEW_FOCUS)[keyof typeof REVIEW_FOCUS];

export const THREE_REVIEW_FOCI: readonly ReviewFocus[] = [
  REVIEW_FOCUS.STRUCTURE,
  REVIEW_FOCUS.BEHAVIOR_EQUIVALENCE,
  REVIEW_FOCUS.SECURITY,
];

export const REVIEW_VERDICT_SHA = 7;

const REVIEW_LABEL = [...THREE_REVIEW_FOCI, REVIEW_FOCUS.SINGLE]
  .map((focus) =>
    focus.replace(ESCAPE, '\\$&').replace('behavior', 'behaviou?r'),
  )
  .join('|');

const REVIEW_LINE = new RegExp(
  `^(${REVIEW_LABEL})\\s*(?:review|reviewer)?\\s*:\\s*(ready|changes requested)\\s+at\\s+([0-9a-f]{7,40})\\b`,
  'i',
);

export const PR_BODY_ISSUE_HINT =
  'PR body lacks issue linkage: add `Closes #N` for the issue this PR completes, `Part of #N` for one part of a larger issue, or a line stating that no issue exists.';

export const PR_REVIEW_HINT =
  'PR body records no independent review verdict: add "- Review: ready at <head sha>" once a reviewer has read the final head.';

export const PR_REVIEW_THREE_HINT =
  'PR body records no independent review verdicts: the PR touches packages/payments-* or packages/protocol, so add "- Structure: ready at <head sha>", "- Behavior equivalence: ready at <head sha>" and "- Security: ready at <head sha>".';

interface ReviewVerdict {
  focus: ReviewFocus;
  verdict: string;
  sha: string;
}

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

function focusOf(label: string): ReviewFocus {
  const key = label
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace('behaviour', 'behavior');
  return (
    THREE_REVIEW_FOCI.find((focus) => focus === key) ?? REVIEW_FOCUS.SINGLE
  );
}

function labelOf(focus: ReviewFocus): string {
  return focus.charAt(0).toUpperCase() + focus.slice(1);
}

function reviewVerdicts(body: string): Map<ReviewFocus, ReviewVerdict> {
  const verdicts = new Map<ReviewFocus, ReviewVerdict>();
  for (const line of withoutExamples(body)) {
    const match = REVIEW_LINE.exec(
      line.replace(LIST_MARKER, '').replace(FORMATTING, ''),
    );
    if (!match) continue;
    const focus = focusOf(match[1] ?? '');
    verdicts.set(focus, {
      focus,
      verdict: (match[2] ?? '').toLowerCase(),
      sha: (match[3] ?? '').toLowerCase(),
    });
  }
  return verdicts;
}

export function requiresThreeReviews(paths: readonly string[]): boolean {
  return paths.some((path) => PAYMENT_PATH.test(path));
}

export function reviewIssues(
  body: string,
  three: boolean,
  head?: string,
): string[] {
  const verdicts = [...reviewVerdicts(body).values()];
  if (verdicts.length === 0)
    return [three ? PR_REVIEW_THREE_HINT : PR_REVIEW_HINT];
  const issues = three
    ? THREE_REVIEW_FOCI.filter(
        (focus) => !verdicts.some((verdict) => verdict.focus === focus),
      ).map(
        (focus) =>
          `PR body lacks the ${labelOf(focus)} review verdict these paths require: add "- ${labelOf(focus)}: ready at <head sha>".`,
      )
    : [];
  for (const verdict of verdicts) {
    if (verdict.verdict === 'changes requested')
      issues.push(
        `the ${labelOf(verdict.focus)} verdict is "changes requested" at ${verdict.sha}: replace it with "ready" once that reviewer read the fixed head.`,
      );
    else if (head !== undefined && !head.toLowerCase().startsWith(verdict.sha))
      issues.push(
        `the ${labelOf(verdict.focus)} verdict reads ${verdict.sha}, not the current head ${head.slice(0, REVIEW_VERDICT_SHA)}: replace it with "- ${labelOf(verdict.focus)}: ready at ${head.slice(0, REVIEW_VERDICT_SHA)}" once that reviewer read this head.`,
      );
  }
  return issues;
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
