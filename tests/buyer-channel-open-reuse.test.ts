import assert from 'node:assert/strict';
import { test } from 'node:test';

import { openReuseWindow } from '@gyblos/buyer/channel-observer';

const clockAt = (read: () => number) => ({ monotonic: read, wall: read });

void test('a reused open read lasts one second from the start of the read and never longer', () => {
  let now = 10_000;
  const reuse = openReuseWindow(clockAt(() => now));
  assert.equal(reuse.fresh('channel'), false);
  const token = reuse.begin('channel');
  reuse.settle('channel', token, true);
  now = 10_999;
  assert.equal(reuse.fresh('channel'), true);
  now = 11_000;
  assert.equal(reuse.fresh('channel'), false);
  assert.equal(reuse.fresh('other'), false);
});

void test('a sleep that stops the monotonic clock cannot extend an open read past one second of wall time', () => {
  let monotonic = 0;
  let wall = 0;
  const reuse = openReuseWindow({
    monotonic: () => monotonic,
    wall: () => wall,
  });
  reuse.settle('channel', reuse.begin('channel'), true);
  monotonic = 300;
  wall = 7_200_000;
  assert.equal(reuse.fresh('channel'), false);
});

void test('a read that is not open clears the open read stored for its channel', () => {
  let now = 0;
  const reuse = openReuseWindow(clockAt(() => now));
  reuse.settle('channel', reuse.begin('channel'), true);
  now = 100;
  reuse.settle('channel', reuse.begin('channel'), false);
  now = 200;
  assert.equal(reuse.fresh('channel'), false);
});

void test('a clock that moves backwards cannot revive an open read after a read that was not open', () => {
  let now = 20_000;
  const reuse = openReuseWindow(clockAt(() => now));
  reuse.settle('channel', reuse.begin('channel'), true);
  now = 15_000;
  reuse.settle('channel', reuse.begin('channel'), false);
  now = 20_400;
  assert.equal(reuse.fresh('channel'), false);
});

void test('a read that never settles, such as a thrown read, leaves nothing to reuse', () => {
  let now = 0;
  const reuse = openReuseWindow(clockAt(() => now));
  reuse.settle('channel', reuse.begin('channel'), true);
  now = 100;
  reuse.begin('channel');
  now = 200;
  assert.equal(reuse.fresh('channel'), false);
});

void test('an older read that finishes later cannot replace the outcome of a newer read', () => {
  let now = 0;
  const reuse = openReuseWindow(clockAt(() => now));
  const older = reuse.begin('channel');
  now = 100;
  const newer = reuse.begin('channel');
  now = 150;
  reuse.settle('channel', newer, false);
  now = 200;
  reuse.settle('channel', older, true);
  assert.equal(reuse.fresh('channel'), false);
});

void test('an older read that finishes after a newer open read keeps the newer open read', () => {
  let now = 0;
  const reuse = openReuseWindow(clockAt(() => now));
  const older = reuse.begin('channel');
  now = 100;
  const newer = reuse.begin('channel');
  now = 150;
  reuse.settle('channel', newer, true);
  now = 200;
  reuse.settle('channel', older, false);
  assert.equal(reuse.fresh('channel'), true);
  now = 1_100;
  assert.equal(reuse.fresh('channel'), false);
});
