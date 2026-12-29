import assert from 'node:assert/strict';
import test from 'node:test';

import {
  channelMoneyKey,
  channelsOverviewView,
  channelSummary,
} from '@gyblos/desktop/channel-rows';
import type { DesktopChannel } from '@gyblos/desktop/channels-model';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';

const row = (patch: Partial<DesktopChannel> = {}): DesktopChannel => ({
  sellerNodeId: 'ab'.repeat(32),
  seller: 'BcCTMCyWh1GHxKTfavFh5tTJ1pRNwtkdiRnXH78MDEb',
  channelId: '4a1MyY9afvdYYH3Ybqb82aNyYyH3D53zM4RcRVHzxjGf',
  state: BUYER_CHANNEL_STATES.OPEN,
  usedAtomic: '250000',
  depositAtomic: '1000000',
  depositPending: false,
  refundSettled: false,
  expiresAt: 100_000_000,
  returnsAtomic: '750000',
  withdrawDelaySeconds: 900,
  legacy: false,
  withdrawRequested: false,
  models: [],
  closedAt: null,
  ...patch,
});

void test('two channels whose deposits are not confirmed show that money as opening, never as 0.00', () => {
  const channels = [
    row({
      state: BUYER_CHANNEL_STATES.OPENING,
      depositPending: true,
      usedAtomic: '0',
    }),
    row({
      state: BUYER_CHANNEL_STATES.UNCERTAIN,
      depositPending: true,
      depositAtomic: '500000',
      usedAtomic: '0',
      returnsAtomic: null,
    }),
  ];
  const view = channelsOverviewView(
    { channels, solLamports: null, elsewhere: [] },
    false,
  );
  assert.deepEqual(view, {
    held: '1.50 opening',
    detail: 'Not confirmed yet, 2 channels',
    row: '2 channels, 1.50 USDC opening, not confirmed yet',
  });
  assert.equal(
    channelSummary(channels, 5),
    '2 of 5 channels in use, 1.50 USDC opening, not confirmed yet',
  );
});

void test('money that is opening is named apart from money held in open channels', () => {
  const opening = row({
    state: BUYER_CHANNEL_STATES.OPENING,
    depositPending: true,
    usedAtomic: '0',
  });
  assert.deepEqual(
    channelsOverviewView(
      { channels: [row(), opening], solLamports: null, elsewhere: [] },
      false,
    ),
    {
      held: '0.75',
      detail: '2 channels, 1.00 more opening',
      row: '2 channels, 0.75 USDC held for sellers, 1.00 opening',
    },
  );
  const spent = row({ usedAtomic: '1000000', returnsAtomic: '0' });
  assert.deepEqual(
    channelsOverviewView(
      { channels: [spent, opening], solLamports: null, elsewhere: [] },
      false,
    ),
    {
      held: '0.00',
      detail: '2 channels, 1.00 more opening',
      row: '2 channels, 0.00 USDC held for sellers, 1.00 opening',
    },
  );
});

void test('a refund the seller already settled is in the wallet and is not counted as held again', () => {
  const settled = row({
    state: BUYER_CHANNEL_STATES.RETURNING,
    refundSettled: true,
  });
  assert.equal(
    channelsOverviewView(
      { channels: [row(), settled], solLamports: null, elsewhere: [] },
      false,
    ).held,
    '0.75',
  );
  const list = (channels: DesktopChannel[]) => ({
    channels,
    solLamports: null,
    elsewhere: [],
  });
  assert.notEqual(
    channelMoneyKey(list([settled])),
    channelMoneyKey(list([{ ...settled, refundSettled: false }])),
  );
});

void test('the channel money key changes only when money enters or leaves a channel', () => {
  const list = (channels: DesktopChannel[]) => ({
    channels,
    solLamports: null,
    elsewhere: [],
  });
  const opening = row({
    state: BUYER_CHANNEL_STATES.OPENING,
    depositPending: true,
    usedAtomic: '0',
  });
  const opened = { ...opening, depositPending: false };
  const key = channelMoneyKey(list([opening]));
  assert.equal(channelMoneyKey(null), null);
  assert.equal(channelMoneyKey(list([{ ...opening }])), key);
  assert.notEqual(channelMoneyKey(list([opened])), key);
  assert.equal(
    channelMoneyKey(list([{ ...opened, usedAtomic: '10000' }])),
    channelMoneyKey(list([opened])),
  );
  assert.notEqual(
    channelMoneyKey(list([{ ...opened, channelId: 'renewed' }])),
    channelMoneyKey(list([opened])),
  );
  assert.notEqual(channelMoneyKey(list([])), key);
});
