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
  first();
  assert.equal(slots.full, false);
  assert.ok(slots.take());
  assert.equal(slots.take(), undefined);
});

void test('releasing a slot twice frees it once', () => {
  const slots = new GenerationSlots(2);
  const first = slots.take();
  assert.ok(first);
  assert.ok(slots.take());
  first();
  first();
  assert.ok(slots.take());
  first();
  assert.equal(slots.full, true);
  assert.equal(slots.take(), undefined);
});

void test('a seller without a limit is never full', () => {
  const slots = new GenerationSlots();
  for (let index = 0; index < 64; index++) assert.ok(slots.take());
  assert.equal(slots.full, false);
});
