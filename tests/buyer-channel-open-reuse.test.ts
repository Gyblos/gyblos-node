import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  observeReusing,
  openReuseWindow,
} from '@gyblos/buyer/channel-observer';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

const clockAt = (read: () => number) => ({ monotonic: read, wall: read });
const signal = new AbortController().signal;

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

void test('an older read that finishes not open clears a newer open read, since a channel that closed stays closed', () => {
  let now = 0;
  const reuse = openReuseWindow(clockAt(() => now));
  const older = reuse.begin('channel');
  now = 100;
  const newer = reuse.begin('channel');
  now = 150;
  reuse.settle('channel', newer, true);
  now = 200;
  reuse.settle('channel', older, false);
  assert.equal(reuse.fresh('channel'), false);
});

void test('a clock whose monotonic part is past the window does not reuse an open read the wall clock keeps inside it', () => {
  let monotonic = 0;
  let wall = 0;
  const reuse = openReuseWindow({
    monotonic: () => monotonic,
    wall: () => wall,
  });
  reuse.settle('channel', reuse.begin('channel'), true);
  monotonic = 5_000;
  wall = 300;
  assert.equal(reuse.fresh('channel'), false);
});

void test('a reuse that throws falls back to one full status read and returns its result', async () => {
  let now = 0;
  const reads = openReuseWindow(clockAt(() => now));
  reads.settle('channel', reads.begin('channel'), true);
  let statusCalls = 0;
  const observer = {
    reused: async () => {
      throw new Error('rpc unavailable');
    },
    status: async () => {
      statusCalls += 1;
      return SESSION_STATES.CLOSED;
    },
  };
  const result = await observeReusing(reads, 'channel', observer, 'id', signal);
  assert.equal(result, SESSION_STATES.CLOSED);
  assert.equal(statusCalls, 1);
  assert.equal(reads.fresh('channel'), false);
});

void test('a reuse that returns open inside the window does not read the status again', async () => {
  let now = 0;
  const reads = openReuseWindow(clockAt(() => now));
  reads.settle('channel', reads.begin('channel'), true);
  let statusCalls = 0;
  const observer = {
    reused: async () => SESSION_STATES.OPEN,
    status: async () => {
      statusCalls += 1;
      return SESSION_STATES.CLOSED;
    },
  };
  const result = await observeReusing(reads, 'channel', observer, 'id', signal);
  assert.equal(result, SESSION_STATES.OPEN);
  assert.equal(statusCalls, 0);
});

void test('a reuse that resolves after the window has passed is not returned, and the status read runs', async () => {
  let now = 0;
  const reads = openReuseWindow(clockAt(() => now));
  reads.settle('channel', reads.begin('channel'), true);
  let statusCalls = 0;
  const observer = {
    reused: async () => {
      now = 2_000;
      return SESSION_STATES.OPEN;
    },
    status: async () => {
      statusCalls += 1;
      return SESSION_STATES.CLOSED;
    },
  };
  const result = await observeReusing(reads, 'channel', observer, 'id', signal);
  assert.equal(result, SESSION_STATES.CLOSED);
  assert.equal(statusCalls, 1);
});

void test('a status read that throws leaves no open read to reuse, while the old open read is still inside its window', async () => {
  let now = 0;
  const reads = openReuseWindow(clockAt(() => now));
  reads.settle('channel', reads.begin('channel'), true);
  now = 100;
  const observer = {
    reused: async () => {
      throw new Error('reuse unavailable');
    },
    status: async () => {
      throw new Error('rpc unavailable');
    },
  };
  await assert.rejects(
    observeReusing(reads, 'channel', observer, 'id', signal),
  );
  now = 200;
  assert.equal(reads.fresh('channel'), false);
});
