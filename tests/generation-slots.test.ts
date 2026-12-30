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

void test('a model waiting for its own borrowed check and a different shared check waits for both', async () => {
  for (const localFirst of [true, false]) {
    const slots = new GenerationSlots(2);
    const check = () =>
      slots.takeForCheck(
        () => {},
        () => true,
      );
    const model = check();
    const sibling = check();
    assert.ok(model && sibling);
    const borrowing = slots.take();
    assert.ok(borrowing && model.replaced);
    const place = slots.take(model);
    assert.ok(place?.ready && sibling.replaced);
    let ready = false;
    const waiting = place.ready.then(() => {
      ready = true;
    });
    const [first, second] = localFirst ? [model, sibling] : [sibling, model];
    first.free();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(ready, false);
    second.free();
    await waiting;
    assert.ok(ready && slots.full);
    place.free();
    borrowing.free();
    assert.equal(slots.full, false);
  }
});
