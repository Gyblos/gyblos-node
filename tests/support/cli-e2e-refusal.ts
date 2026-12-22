import assert from 'node:assert/strict';

import type { CliE2eOutcome } from './cli-e2e-process';

export function refusedInOneLine(
  outcome: CliE2eOutcome,
  root: string,
  expected: RegExp,
) {
  assert.equal(outcome.code, 1, outcome.stderr);
  assert.equal(outcome.stdout, '');
  assert.match(outcome.stderr, expected);
  assert.equal(outcome.stderr.trimEnd().split('\n').length, 1, outcome.stderr);
  assert.equal(outcome.stderr.includes(root), false, outcome.stderr);
}
