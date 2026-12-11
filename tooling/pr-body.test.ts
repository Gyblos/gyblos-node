import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { PR_BODY_ISSUE_HINT, prBodyIssues } from './pr-body';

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
