import assert from 'node:assert/strict';
import test from 'node:test';

import {
  PREVIEW_SIGNAL,
  previewChannelStatus,
} from '../../lab/tools/desktop-preview/channel-status';
import {
  PREVIEW_CHANNEL_STATE,
  type PreviewChannelState,
} from '../../lab/tools/desktop-preview/constants';

const status = (state: PreviewChannelState, endsInMinutes = 42) =>
  previewChannelStatus({ state, endsInMinutes }, '0.42 USDC', 15);

void test('a channel that is working spins, one that waits drains a ring, and a settled one stays still', () => {
  const signals = Object.values(PREVIEW_CHANNEL_STATE).map((state) => [
    state,
    status(state).signal,
  ]);
  assert.deepEqual(Object.fromEntries(signals), {
    opening: PREVIEW_SIGNAL.WORKING,
    open: PREVIEW_SIGNAL.STILL,
    expiring: PREVIEW_SIGNAL.TIME,
    expired: PREVIEW_SIGNAL.STILL,
    returning: PREVIEW_SIGNAL.WORKING,
    closed: PREVIEW_SIGNAL.NONE,
    uncertain: PREVIEW_SIGNAL.WORKING,
    'needs-sol': PREVIEW_SIGNAL.STILL,
    closing: PREVIEW_SIGNAL.WORKING,
    'no-answer': PREVIEW_SIGNAL.TIME,
  });
});

void test('only a channel that needs the buyer is amber, and only an open one is green', () => {
  for (const state of Object.values(PREVIEW_CHANNEL_STATE)) {
    const expected =
      state === PREVIEW_CHANNEL_STATE.OPEN
        ? 'success'
        : state === PREVIEW_CHANNEL_STATE.NEEDS_SOL
          ? 'warning'
          : 'neutral';
    assert.equal(status(state).tone, expected, state);
  }
});

void test('an ending channel says how long is left and its ring drains with it', () => {
  const later = status(PREVIEW_CHANNEL_STATE.EXPIRING, 30);
  const sooner = status(PREVIEW_CHANNEL_STATE.EXPIRING, 6);
  assert.equal(sooner.text, 'Ends in 6 min');
  assert.equal(later.left, 50);
  assert.equal(sooner.left, 10);
  assert.equal(status(PREVIEW_CHANNEL_STATE.EXPIRING, 600).left, 100);
});

void test('the time beside a state says when it ends or ended, once', () => {
  assert.equal(status(PREVIEW_CHANNEL_STATE.OPEN, 1430).detail, '23 h left');
  assert.equal(
    status(PREVIEW_CHANNEL_STATE.EXPIRED, -3).detail,
    'Ended 3 min ago',
  );
  assert.equal(
    status(PREVIEW_CHANNEL_STATE.CLOSED, -95).detail,
    'Closed 1 h ago',
  );
  assert.equal(status(PREVIEW_CHANNEL_STATE.EXPIRING, 8).detail, undefined);
});
