import assert from 'node:assert/strict';
import { test } from 'node:test';

import { residentProof } from './channel-resident-proof';

const expected = new Map([
  ['a', 8],
  ['b', 16],
]);

void test('C03 a repeated terminal cannot stand in for a missing sibling at the same total', () => {
  const proof = residentProof();
  proof.accept('a', 8);
  assert.throws(() => {
    proof.accept('a', 16);
    proof.check(expected);
  });
});

void test('C03 the right total cannot hide a swapped request charge', () => {
  const proof = residentProof();
  proof.accept('b', 8);
  proof.accept('a', 16);
  assert.throws(() => proof.check(expected));
});

void test('C03 interleaved terminal approvals match by request ID regardless of position', () => {
  const proof = residentProof();
  proof.accept('b', 16);
  proof.accept('a', 8);
  proof.check(expected);
});
