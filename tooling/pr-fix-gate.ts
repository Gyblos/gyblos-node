import { RELEASE_BASE, withoutExamples } from './pr-body';

const FIX_GATE_VARIABLES = {
  TITLE: 'PR_TITLE',
  BODY: 'PR_BODY',
  FILES: 'PR_FILES',
  BASE: 'PR_BASE',
} as const;

const ACTIONS_VARIABLE = 'GITHUB_ACTIONS';

export const FIX_GATE_RULE =
  "fix PR that changes payment code must add or change a test file under `tests/` or a package's `test/` directory";

export const FIX_GATE_HINT =
  'Add the regression test that fails without this fix to the same PR, or drop the fix marker when this is not a bug fix.';

const FIX_TITLE = /^fix(?:\(|:)/i;
const FIX_HEADING = /^ {0,3}#{1,6}\s+fix\b/i;
const PAYMENT_SOURCE = /^packages\/(?:payments-[^/]+|x402-upto-metered)\/src\//;
const PAYMENT_TEST = /^(?:tests\/.+\.tsx?|packages\/[^/]+\/test\/.+\.tsx?)$/;
const TEST_STATUSES = new Set(['A', 'M', 'C', 'R', 'T']);

interface ChangeFile {
  status: string;
  path: string;
}

interface FixGateRun {
  exitCode: number;
  lines: string[];
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function changes(files: string): ChangeFile[] {
  return files
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => {
      const [status, ...path] = line.split('\t');
      const changed = path.at(-1);
      return changed === undefined
        ? { status: '', path: status ?? '' }
        : { status: status?.charAt(0) ?? '', path: changed };
    });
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
): FixGateRun {
  if (environment[ACTIONS_VARIABLE] === 'true')
    return {
      exitCode: 1,
      lines: [
        `fix-gate: cannot evaluate — ${missing.join(', ')} unset; the workflow must pass the pull request title, body, base and changed files.`,
      ],
    };
  return {
    exitCode: 0,
    lines: [
      `fix-gate: not run — no pull request context (${missing.join(', ')} unset); the PR body workflow runs it with ${FIX_GATE_VARIABLES.TITLE}, ${FIX_GATE_VARIABLES.BODY}, ${FIX_GATE_VARIABLES.BASE} and ${FIX_GATE_VARIABLES.FILES}.`,
    ],
  };
}

export function fixGateRun(
  environment: Record<string, string | undefined>,
): FixGateRun {
  const required = [
    FIX_GATE_VARIABLES.TITLE,
    FIX_GATE_VARIABLES.BODY,
    FIX_GATE_VARIABLES.BASE,
    FIX_GATE_VARIABLES.FILES,
  ];
  const missing = required.filter((name) => environment[name] === undefined);
  if (missing.length > 0) return notRun(missing, environment);
  if (environment[FIX_GATE_VARIABLES.BASE] === RELEASE_BASE)
    return {
      exitCode: 0,
      lines: ['fix-gate: not run for a release PR into main.'],
    };
  const marker = fixMarker(
    environment[FIX_GATE_VARIABLES.TITLE] ?? '',
    environment[FIX_GATE_VARIABLES.BODY] ?? '',
  );
  const files = changes(environment[FIX_GATE_VARIABLES.FILES] ?? '');
  if (environment[ACTIONS_VARIABLE] === 'true' && files.length === 0)
    return {
      exitCode: 1,
      lines: [
        'fix-gate: cannot evaluate — PR_FILES is empty in Actions; the collect step produced no changed files.',
      ],
    };
  const payment = files
    .filter((file) => PAYMENT_SOURCE.test(file.path))
    .map((file) => file.path);
  const tests = files.filter(
    (file) => TEST_STATUSES.has(file.status) && PAYMENT_TEST.test(file.path),
  );
  if (marker === undefined)
    return {
      exitCode: 0,
      lines: [
        `fix-gate: pass — not a fix: ${plural(files.length, 'changed file')}.`,
      ],
    };
  if (
    payment.length > 0 &&
    tests.length === 0 &&
    files.some((file) => file.status.length === 0)
  )
    return {
      exitCode: 1,
      lines: [
        'fix-gate: cannot evaluate — PR_FILES carries paths without a git status; pass the output of `git diff --name-status` (status, tab, path).',
      ],
    };
  if (payment.length === 0 || tests.length > 0)
    return {
      exitCode: 0,
      lines: [
        `fix-gate: pass — fix PR: ${plural(payment.length, 'payment source file')} changed, ${plural(tests.length, 'test file')} changed.`,
      ],
    };
  return {
    exitCode: 1,
    lines: [
      `fix-gate: ${FIX_GATE_RULE}.`,
      `Marked as a fix by ${marker}; payment code changed: ${payment.join(', ')}.`,
      FIX_GATE_HINT,
    ],
  };
}
