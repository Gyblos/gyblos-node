import assert from 'node:assert/strict';
import test from 'node:test';

import { requotedChannel } from '@gyblos/buyer/requoted-channel';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

void test('a re-quoted attempt keeps an open channel with its remaining balance and needs no deposit', () => {
  const open = {
    channelId: 'channel-a',
    blocker: null,
    channelRemainingAtomic: '500',
  };
  assert.deepEqual(requotedChannel(open), open);
});

void test('a re-quoted attempt that would need a renewal deposit is refused as a replacement', () => {
  assert.deepEqual(
    requotedChannel({
      channelId: 'channel-a',
      renewalDepositAtomic: '10000',
      blocker: null,
      channelRemainingAtomic: '5000',
    }),
    {
      blocker: SESSION_CODES.REPLACEMENT_REQUIRED,
      channelRemainingAtomic: null,
    },
  );
});

void test('a re-quoted attempt with no existing channel is refused, so no first deposit is opened for it', () => {
  assert.equal(
    requotedChannel({ blocker: null, channelRemainingAtomic: null }).blocker,
    SESSION_CODES.REPLACEMENT_REQUIRED,
  );
});

void test('a blocker already set on the re-quoted attempt is kept, not replaced', () => {
  assert.equal(
    requotedChannel({
      blocker: SESSION_CODES.LIMIT,
      channelRemainingAtomic: null,
    }).blocker,
    SESSION_CODES.LIMIT,
  );
});
