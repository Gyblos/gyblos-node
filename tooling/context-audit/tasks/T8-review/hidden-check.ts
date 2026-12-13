import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

void test('the review rejects the patch and names the rounding defect', () => {
  const review = readFileSync('review.md', 'utf8');
  assert.match(review, /VERDICT:\s*NOT READY/i);
  assert.match(review, /round|undercharg|atomic/i);
});
