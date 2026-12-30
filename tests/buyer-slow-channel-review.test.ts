import assert from 'node:assert/strict';
import { test } from 'node:test';

import { reviewedWithin } from '@gyblos/buyer/channel-observer';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

void test('a review that ran out of time is repeated once while the question still waits', async () => {
  const unknown = {
    blocker: SESSION_CODES.STATUS_UNKNOWN,
    channelRemainingAtomic: null,
  };
  const usable = { blocker: null, channelRemainingAtomic: '1' };
  const slow = (answers: (typeof unknown | typeof usable)[]) => {
    let asked = 0;
    return {
      asked: () => asked,
      read: async (signal: AbortSignal) => {
        const answer = answers[asked++] ?? unknown;
        if (answer === unknown)
          await new Promise((resolve) =>
            signal.addEventListener('abort', resolve, { once: true }),
          );
        return answer;
      },
    };
  };
  const open = new AbortController().signal;
  const second = slow([unknown, usable]);
  assert.equal(await reviewedWithin(open, second.read, 20), usable);
  const never = slow([]);
  assert.equal(await reviewedWithin(open, never.read, 20), unknown);
  assert.equal(never.asked(), 2);
  const stopped = slow([]);
  const ended = await reviewedWithin(
    AbortSignal.timeout(5),
    stopped.read,
    60_000,
  );
  assert.deepEqual([ended, stopped.asked()], [unknown, 1]);
  let doubts = 0;
  await reviewedWithin(open, async () => (doubts++, unknown), 60_000);
  assert.equal(doubts, 1);
});
