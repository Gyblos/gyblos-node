import assert from 'node:assert/strict';
import { test } from 'node:test';

import { openReuseWindow } from '@gyblos/buyer/channel-observer';

void test('a reused open read lasts one second from the start of the read and never longer', () => {
  let now = 10_000;
  const reuse = openReuseWindow(() => now);
  assert.equal(reuse.fresh('channel'), false);
  reuse.remember('channel', 10_000);
  now = 10_999;
  assert.equal(reuse.fresh('channel'), true);
  now = 11_000;
  assert.equal(reuse.fresh('channel'), false);
  assert.equal(reuse.fresh('other'), false);
});

void test('a clock that moves backwards never extends a reused open read', () => {
  let now = 20_000;
  const reuse = openReuseWindow(() => now);
  reuse.remember('channel', 20_000);
  now = 19_000;
  assert.equal(reuse.fresh('channel'), false);
});
