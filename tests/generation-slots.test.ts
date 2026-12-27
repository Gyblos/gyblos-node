import assert from 'node:assert/strict';
import test from 'node:test';

import { GenerationSlots } from '@gyblos/core/generation-slots';

void test('a seller never hands out more slots than its limit', () => {
  const slots = new GenerationSlots(2);
  const first = slots.take();
  assert.ok(first);
  assert.equal(slots.full, false);
  assert.ok(slots.take());
  assert.equal(slots.full, true);
  assert.equal(slots.take(), undefined);
  first.free();
  assert.equal(slots.full, false);
  assert.ok(slots.take());
  assert.equal(slots.take(), undefined);
});

void test('releasing a slot twice frees it once', () => {
  const slots = new GenerationSlots(2);
  const first = slots.take();
  assert.ok(first);
  assert.ok(slots.take());
  first.free();
  first.free();
  assert.ok(slots.take());
  first.free();
  assert.equal(slots.full, true);
  assert.equal(slots.take(), undefined);
});

void test('a slot limit is a whole number of at least one', () => {
  for (const limit of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])
    assert.throws(() => new GenerationSlots(limit), RangeError);
});
