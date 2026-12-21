import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CHANNEL_VIEW,
  channelNeedsAction,
  openingMessage,
} from '@gyblos/desktop/channel-rows';
import type { DesktopChannel } from '@gyblos/desktop/channels-model';

void test('Opening adds a Billing action only for buyers that can check the pool', () => {
  assert.equal(channelNeedsAction(CHANNEL_VIEW.OPENING, true), true);
  assert.equal(channelNeedsAction(CHANNEL_VIEW.OPENING, false), false);
  assert.equal(channelNeedsAction(CHANNEL_VIEW.UNCERTAIN, true), false);
  assert.equal(channelNeedsAction(CHANNEL_VIEW.CLOSED, true), false);
  assert.equal(channelNeedsAction(CHANNEL_VIEW.OPEN, false), true);
  assert.equal(channelNeedsAction(CHANNEL_VIEW.NEEDS_SOL, false), true);
});

void test('an opening check reports only the refreshed seller and channel and its recorded return', () => {
  const opening = { sellerNodeId: 'ab'.repeat(32), channelId: 'original' };
  const current = { ...opening, state: CHANNEL_VIEW.OPEN, returnsAtomic: null };
  const closed = {
    ...opening,
    state: CHANNEL_VIEW.CLOSED,
    returnsAtomic: '750000',
  };
  const message = (...rows: Pick<DesktopChannel, keyof typeof current>[]) =>
    openingMessage(opening, rows);
  const pending = 'The channel is still opening. Check again later.';
  assert.equal(message({ ...current, state: CHANNEL_VIEW.OPENING }), pending);
  assert.equal(message(current), 'Channel open. You can use this seller.');
  assert.equal(
    message(closed),
    'Deposit returned · 0.75 USDC back in your wallet',
  );
  for (const rows of [
    [],
    [{ ...closed, sellerNodeId: 'cd'.repeat(32) }],
    [{ ...closed, channelId: 'replacement' }],
    [{ ...closed, returnsAtomic: null }],
    [{ ...closed, returnsAtomic: '0' }],
    [{ ...current, state: CHANNEL_VIEW.UNCERTAIN }],
  ])
    assert.doesNotMatch(
      message(...rows),
      /returned|Channel open|still opening/,
    );
});
