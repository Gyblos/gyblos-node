import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  PR_BODY_ISSUE_HINT,
  PR_REVIEW_HINT,
  prBodyIssues,
  requiresThreeReviews,
  reviewIssues,
} from './pr-body';

const ROOT = join(import.meta.dirname, '..');
const TEMPLATE = await readFile(
  join(ROOT, '.github/pull_request_template.md'),
  'utf8',
);

void test('pr body: the unticked template alone does not link an issue', () => {
  assert.deepEqual(prBodyIssues(TEMPLATE), [PR_BODY_ISSUE_HINT]);
});

void test('pr body: a closing or partial issue reference passes', () => {
  assert.deepEqual(prBodyIssues(`Work.\n\nCloses #553\n`), []);
  assert.deepEqual(prBodyIssues(`Work.\n\nPart of #553\n`), []);
  assert.deepEqual(prBodyIssues(`resolves #12`), []);
  assert.deepEqual(
    prBodyIssues('Closes https://github.com/Gyblos/gyblos-node/issues/553\n'),
    [],
  );
  assert.deepEqual(prBodyIssues('Closes Gyblos/gyblos-node#553\n'), []);
});

void test('pr body: fenced examples and HTML comments do not link an issue', () => {
  assert.deepEqual(prBodyIssues('Example:\n\n```\nCloses #5\n```\n'), [
    PR_BODY_ISSUE_HINT,
  ]);
  assert.deepEqual(prBodyIssues('<!--\nCloses #5\n-->\n<!-- Part of #7 -->'), [
    PR_BODY_ISSUE_HINT,
  ]);
  assert.deepEqual(prBodyIssues('<!-- a -->\nCloses #5\n<!-- b -->'), []);
  assert.deepEqual(
    prBodyIssues('<!-- Closes #5 -->\nBody without linkage.\n'),
    [PR_BODY_ISSUE_HINT],
  );
});

void test('pr body: an explicit no-issue line passes and the template checkbox does not', () => {
  assert.deepEqual(prBodyIssues('Adds a check.\n\nNo issue exists.\n'), []);
  assert.deepEqual(
    prBodyIssues('Adds a check.\n\nNo tracking issue exists.\n'),
    [],
  );
  assert.deepEqual(
    prBodyIssues('Adds a check.\n\nNo issue with the approach.\n'),
    [PR_BODY_ISSUE_HINT],
  );
  assert.deepEqual(prBodyIssues('Adds a check.\n\n- [x] Closes #123\n'), []);
  assert.deepEqual(
    prBodyIssues('Adds a check.\n\nNo issue exists in this repository.\n'),
    [],
  );
  assert.deepEqual(prBodyIssues('No issue exists; see #5.\n'), []);
  assert.deepEqual(prBodyIssues(`${TEMPLATE}\nno issue exists\n`), []);
});

void test('pr body: a release PR into main is exempt', () => {
  assert.deepEqual(prBodyIssues('Release 0.2.0.\n', 'main'), []);
  assert.deepEqual(prBodyIssues('Feature.\n', 'develop'), [PR_BODY_ISSUE_HINT]);
});

void test('pr body: a body without linkage fails with the correction', () => {
  const issues = prBodyIssues('## Problem\n\nSomething changed.\n');
  assert.deepEqual(issues, [PR_BODY_ISSUE_HINT]);
  assert.match(issues[0] ?? '', /Closes #N/);
});

void test('pr body: one reviewer line satisfies a PR outside the payment paths', () => {
  assert.deepEqual(reviewIssues('- Review: ready at 4f2a1c9\n', false), []);
  assert.deepEqual(
    reviewIssues('Work.\n\n- Security reviewer: ready at 4f2a1c9bc\n', false),
    [],
  );
});

void test('pr body: a PR recording no reviewer line fails with the line to add', () => {
  const issues = reviewIssues(`${TEMPLATE}\nNo issue exists.\n`, false);
  assert.deepEqual(issues, [PR_REVIEW_HINT]);
  assert.match(issues[0] ?? '', /- Review: ready at <head sha>/);
});

void test('pr body: a payments PR with one reviewer fails and names the missing two', () => {
  const issues = reviewIssues('- Security: ready at 4f2a1c9\n', true);
  assert.equal(issues.length, 2);
  assert.match(issues[0] ?? '', /structure .*add "- Structure: ready/i);
  assert.match(
    issues[1] ?? '',
    /behavior equivalence .*add "- Behavior equivalence: ready/i,
  );
});

void test('pr body: a payments PR with all three reviewers passes', () => {
  assert.deepEqual(
    reviewIssues(
      '- Structure: ready at 4f2a1c9\n- Behavior equivalence: ready at 4f2a1c9\n- Security: ready at 4f2a1c9\n',
      true,
    ),
    [],
  );
});

void test('pr body: changes requested and placeholder verdicts do not pass', () => {
  assert.equal(
    reviewIssues('- Review: changes requested at 4f2a1c9\n', false).length,
    1,
  );
  assert.deepEqual(reviewIssues('- Review: ready at <head sha>\n', false), [
    PR_REVIEW_HINT,
  ]);
  assert.deepEqual(
    reviewIssues('```\n- Review: ready at 4f2a1c9\n```\n', false),
    [PR_REVIEW_HINT],
  );
});

void test('pr body: payment and protocol paths need three reviewers', () => {
  assert.equal(
    requiresThreeReviews(['packages/payments-solana/src/x.ts']),
    true,
  );
  assert.equal(requiresThreeReviews(['packages/protocol/src/y.ts']), true);
  assert.equal(
    requiresThreeReviews(['apps/node/src/x.ts', 'AGENTS.md']),
    false,
  );
  assert.equal(
    requiresThreeReviews(['packages/payments-solana-tooling/x.ts']),
    true,
  );
  assert.equal(requiresThreeReviews([]), false);
});

void test('pr body check: a missing file list reports not run instead of passing', () => {
  const run = (env: Record<string, string>) =>
    spawnSync(process.execPath, [join(ROOT, 'tooling/pr-body.ts')], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, ...env },
    });
  const body = 'Work.\n\nCloses #1\n- Review: ready at 4f2a1c9\n';
  const notRun = run({ PR_BODY: body, PR_FILES: '', PR_BASE: 'no-such-base' });
  assert.equal(notRun.status, 1);
  assert.match(notRun.stderr, /review depth: not run/);
  const noHead = run({
    PR_BODY: body,
    PR_FILES: 'tooling/pr-body.ts',
    PR_HEAD: '',
  });
  assert.equal(noHead.status, 1);
  assert.match(noHead.stderr, /review depth: not run/);
  const passed = run({
    PR_BODY: body,
    PR_FILES: 'tooling/pr-body.ts',
    PR_HEAD: '4f2a1c9bc0ffee',
  });
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /the one independent review verdict/);
  const payments = run({
    PR_BODY: body,
    PR_FILES: 'packages/protocol/src/envelope.ts',
    PR_HEAD: '4f2a1c9bc0ffee',
  });
  assert.equal(payments.status, 1);
  assert.match(payments.stderr, /lacks the security review verdict/i);
});

void test('pr body check: a verdict read at another head fails', () => {
  const result = spawnSync(
    process.execPath,
    [join(ROOT, 'tooling/pr-body.ts')],
    {
      cwd: ROOT,
      encoding: 'utf8',
      env: {
        ...process.env,
        PR_BODY: 'Work.\n\nCloses #1\n- Review: ready at deadbee\n',
        PR_FILES: 'tooling/pr-body.ts',
        PR_HEAD: '4f2a1c9bc0ffee',
      },
    },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /reads deadbee, not the current head/i);
});

function git(cwd: string, args: readonly string[]): string {
  const result = spawnSync('git', [...args], { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

void test('pr body check: a rename out of the payment paths still needs three verdicts', () => {
  const root = mkdtempSync(join(tmpdir(), 'pr-body-rename-'));
  try {
    git(root, ['init', '-b', 'develop', '--quiet']);
    git(root, ['config', 'user.name', 'PR body test']);
    git(root, ['config', 'user.email', 'pr-body@example.invalid']);
    const file = join(root, 'packages/protocol/src/canonical.ts');
    mkdirSync(join(root, 'packages/protocol/src'), { recursive: true });
    writeFileSync(file, 'export const canonical = 1;\n');
    git(root, ['add', '.']);
    git(root, ['commit', '--quiet', '-m', 'add canonical']);
    git(root, ['checkout', '--quiet', '-b', 'feature']);
    mkdirSync(join(root, 'packages/core/src'), { recursive: true });
    git(root, [
      'mv',
      'packages/protocol/src/canonical.ts',
      'packages/core/src/canonical.ts',
    ]);
    git(root, ['commit', '--quiet', '-m', 'move canonical']);
    git(root, ['remote', 'add', 'origin', '.']);
    git(root, ['update-ref', 'refs/remotes/origin/develop', 'develop']);
    const head = git(root, ['rev-parse', 'HEAD']);
    const result = spawnSync(
      process.execPath,
      [join(ROOT, 'tooling/pr-body.ts')],
      {
        cwd: root,
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH ?? '',
          PR_BODY: `Work.\n\nCloses #1\n- Review: ready at ${head.slice(0, 7)}\n`,
          PR_BASE: 'develop',
          PR_HEAD: head,
        },
      },
    );
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /lacks the security review verdict/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test('pr body: a British spelling and a reviewer suffix still pass', () => {
  assert.deepEqual(
    reviewIssues(
      '- Structure review: ready at 4f2a1c9\n- Behaviour equivalence: ready at 4f2a1c9\n- Security reviewer: ready at 4f2a1c9\n',
      true,
    ),
    [],
  );
});

void test('pr body workflow runs the checker without installing the workspace', async () => {
  const workflow = await readFile(
    join(ROOT, '.github/workflows/pr-body.yml'),
    'utf8',
  );
  assert.match(workflow, /^ +- run: node tooling\/pr-body\.ts$/m);
  assert.doesNotMatch(workflow, /pnpm|--import tsx/);
});
