import { withoutExamples } from './pr-body';

export const FIX_GATE_VARIABLES = {
  TITLE: 'PR_TITLE',
  BODY: 'PR_BODY',
  FILES: 'PR_FILES',
  BASE: 'PR_BASE',
} as const;

export const FIX_GATE_ACTIONS_VARIABLE = 'GITHUB_ACTIONS';

export const FIX_GATE_RULE =
  'fix PR that changes payment code must add or change a test under `tests/` or `packages/payments-*/test/`';

export const FIX_GATE_HINT =
  'Add the regression test that fails without this fix to the same PR, or drop the fix marker when this is not a bug fix.';

const RELEASE_BASE = 'main';
const FIX_TITLE = /^fix(?:\(|:)/i;
const FIX_HEADING = /^#{1,6}\s+fix\b/i;
const PAYMENT_SOURCE = /^packages\/payments-[^/]+\/src\//;
const PAYMENT_TEST = /^(?:tests\/|packages\/payments-[^/]+\/test\/)/;

export interface FixGateRun {
  exitCode: number;
  lines: string[];
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function changedFiles(files: string): string[] {
  return files
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function fixMarker(title: string, body: string): string | undefined {
  const heading = title.trim();
  if (FIX_TITLE.test(heading)) return `the title ${JSON.stringify(heading)}`;
  if (withoutExamples(body).some((line) => FIX_HEADING.test(line)))
    return 'the Fix section';
  return undefined;
}

function notRun(
  missing: string[],
  environment: Record<string, string | undefined>,
) {
  if (environment[FIX_GATE_ACTIONS_VARIABLE] !== undefined)
    return {
      exitCode: 1,
      lines: [
        `fix-test-gate: cannot evaluate — ${missing.join(', ')} unset; the workflow must pass the pull request title, body and changed files.`,
      ],
    };
  return {
    exitCode: 0,
    lines: [
      `fix-test-gate: not run — no pull request context (${missing.join(', ')} unset); the PR body workflow runs it with ${FIX_GATE_VARIABLES.TITLE}, ${FIX_GATE_VARIABLES.BODY} and ${FIX_GATE_VARIABLES.FILES}.`,
    ],
  };
}

export function fixGateRun(
  environment: Record<string, string | undefined>,
): FixGateRun {
  const required = [
    FIX_GATE_VARIABLES.TITLE,
    FIX_GATE_VARIABLES.BODY,
    FIX_GATE_VARIABLES.FILES,
  ];
  const missing = required.filter((name) => environment[name] === undefined);
  if (missing.length > 0) return notRun(missing, environment);
  if (environment[FIX_GATE_VARIABLES.BASE] === RELEASE_BASE)
    return {
      exitCode: 0,
      lines: ['fix-test-gate: not run for a release PR into main.'],
    };
  const marker = fixMarker(
    environment[FIX_GATE_VARIABLES.TITLE] ?? '',
    environment[FIX_GATE_VARIABLES.BODY] ?? '',
  );
  const files = changedFiles(environment[FIX_GATE_VARIABLES.FILES] ?? '');
  const payment = files.filter((path) => PAYMENT_SOURCE.test(path));
  const tests = files.filter((path) => PAYMENT_TEST.test(path));
  if (marker === undefined)
    return {
      exitCode: 0,
      lines: [
        `fix-test-gate: pass — not a fix: ${plural(files.length, 'changed file')}.`,
      ],
    };
  if (payment.length === 0 || tests.length > 0)
    return {
      exitCode: 0,
      lines: [
        `fix-test-gate: pass — fix PR: ${plural(payment.length, 'payment source file')} changed, ${plural(tests.length, 'test file')} changed.`,
      ],
    };
  return {
    exitCode: 1,
    lines: [
      `fix-test-gate: ${FIX_GATE_RULE}.`,
      `Marked as a fix by ${marker}; payment code changed: ${payment.join(', ')}.`,
      FIX_GATE_HINT,
    ],
  };
}
