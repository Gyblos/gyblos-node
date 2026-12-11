import assert from 'node:assert/strict';
import test from 'node:test';

import { argumentTableIssues, wordOwnerIssues } from './cli-literal-words';

const OWNER = 'apps/node/src/owner.ts';
const OWNERS = [{ name: 'OWNED', file: OWNER }];

void test('an owner table declared with let is rejected: it must be a constant', () => {
  const issues = wordOwnerIssues(
    OWNERS,
    new Map([[OWNER, "export let OWNED = { A: 'seller' };\n"]]),
  );
  assert.equal(issues.length, 1);
});

void test('an owner table declared with const is accepted', () => {
  assert.deepEqual(
    wordOwnerIssues(
      OWNERS,
      new Map([[OWNER, "export const OWNED = { A: 'seller' };\n"]]),
    ),
    [],
  );
});

void test('a command word nested inside an argument table is reported', () => {
  const issues = argumentTableIssues(
    [
      {
        name: 'NESTED',
        file: 'apps/node/src/constants.ts',
        reason: 'A nested table of values that are not commands at all.',
        values: { group: { inner: 'seller' } },
      },
    ],
    new Set(['seller']),
  );
  assert.equal(issues.length, 1);
});
