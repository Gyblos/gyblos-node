import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  checkAfterAnswer,
  observeReusing,
  openReuseWindow,
} from '@gyblos/buyer/channel-observer';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';
import {
  createRequestTimer,
  currentRequestTimer,
  runWithRequestTimer,
} from '@gyblos/runtime/request-timing';

const clockAt = (read: () => number) => ({ monotonic: read, wall: read });
const signal = new AbortController().signal;

void test('a reused open read lasts sixty seconds from the start of the read and never longer', () => {
  let now = 10_000;
  const reuse = openReuseWindow(clockAt(() => now));
  assert.equal(reuse.fresh('channel'), false);
  const token = reuse.begin('channel');
  reuse.settle('channel', token, true);
  now = 69_999;
  assert.equal(reuse.fresh('channel'), true);
  now = 70_000;
  assert.equal(reuse.fresh('channel'), false);
  assert.equal(reuse.fresh('other'), false);
});

void test('a sleep that stops the monotonic clock cannot extend an open read past sixty seconds of wall time', () => {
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
  monotonic = 60_000;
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
      now = 60_000;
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

const settled = () => new Promise((resolve) => setImmediate(resolve));

void test('a reuse fifteen seconds after the last status starts one background status read and does not wait for it', async () => {
  let now = 0;
  const reads = openReuseWindow(clockAt(() => now));
  reads.settle('channel', reads.begin('channel'), true);
  let statusCalls = 0;
  let finish: (state: string) => void = () => {};
  const observer = {
    reused: async () => SESSION_STATES.OPEN,
    status: () => {
      statusCalls += 1;
      return new Promise<typeof SESSION_STATES.OPEN>((resolve) => {
        finish = () => resolve(SESSION_STATES.OPEN);
      });
    },
  };
  now = 14_999;
  await observeReusing(reads, 'channel', observer, 'id', signal);
  assert.equal(statusCalls, 0);
  now = 15_000;
  assert.equal(
    await observeReusing(reads, 'channel', observer, 'id', signal),
    SESSION_STATES.OPEN,
  );
  await observeReusing(reads, 'channel', observer, 'id', signal);
  assert.equal(statusCalls, 1);
  finish(SESSION_STATES.OPEN);
  await settled();
  now = 74_999;
  assert.equal(reads.fresh('channel'), true);
});

void test('a background status read that fails or finds the channel not open makes the next request read the status first', async () => {
  for (const outcome of ['throws', SESSION_STATES.CLOSED] as const) {
    let now = 0;
    const reads = openReuseWindow(clockAt(() => now));
    reads.settle('channel', reads.begin('channel'), true);
    const observer = {
      reused: async () => SESSION_STATES.OPEN,
      status: async () => {
        if (outcome === 'throws') throw new Error('rpc unavailable');
        return outcome;
      },
    };
    now = 20_000;
    await observeReusing(reads, 'channel', observer, 'id', signal);
    await settled();
    assert.equal(reads.fresh('channel'), false, outcome);
  }
});

void test('a settle seen after the answer makes the next request read the status, so no further request uses that channel', async () => {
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
    unchanged: async () => undefined,
  };
  now = 1_000;
  await checkAfterAnswer(reads, 'channel', observer, 'id', signal);
  assert.equal(
    await observeReusing(reads, 'channel', observer, 'id', signal),
    SESSION_STATES.CLOSED,
  );
  assert.equal(statusCalls, 1);
});

void test('a check after the answer that cannot read the chain also makes the next request read the status', async () => {
  const reads = openReuseWindow(clockAt(() => 0));
  reads.settle('channel', reads.begin('channel'), true);
  await checkAfterAnswer(
    reads,
    'channel',
    {
      unchanged: async () => {
        throw new Error('rpc unavailable');
      },
    },
    'id',
    signal,
  );
  assert.equal(reads.fresh('channel'), false);
});

void test('an unchanged channel after the answer keeps the reuse window', async () => {
  const reads = openReuseWindow(clockAt(() => 0));
  reads.settle('channel', reads.begin('channel'), true);
  await checkAfterAnswer(
    reads,
    'channel',
    { unchanged: async () => 1n },
    'id',
    signal,
  );
  assert.equal(reads.fresh('channel'), true);
});

void test('the background status read and the check after the answer run outside the request timer, so they never count as reads of the request', async () => {
  let now = 0;
  const reads = openReuseWindow(clockAt(() => now));
  reads.settle('channel', reads.begin('channel'), true);
  const timers: unknown[] = [];
  const observer = {
    reused: async () => SESSION_STATES.OPEN,
    status: async () => {
      timers.push(currentRequestTimer());
      return SESSION_STATES.OPEN;
    },
    unchanged: async () => {
      timers.push(currentRequestTimer());
      return 1n;
    },
  };
  now = 20_000;
  await runWithRequestTimer(createRequestTimer(), async () => {
    await observeReusing(reads, 'channel', observer, 'id', signal);
    await settled();
    await checkAfterAnswer(reads, 'channel', observer, 'id', signal);
  });
  assert.deepEqual(timers, [undefined, undefined]);
});
