import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { CHANNEL_LIST_PHASES } from '@gyblos/desktop/channels-constants';
import { channelListHandlers } from '@gyblos/desktop/channels-handlers';
import { desktopChannelList } from '@gyblos/desktop/channels-list';
import {
  CHANNEL_SCAN,
  DESKTOP_CHANNELS,
  parseDesktopChannels,
} from '@gyblos/desktop/channels-model';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';

const ROW = {
  sellerNodeId: 'ab'.repeat(32),
  seller: 'BcCTMCyWh1GHxKTfavFh5tTJ1pRNwtkdiRnXH78MDEb',
  channelId: '4a1MyY9afvdYYH3Ybqb82aNyYyH3D53zM4RcRVHzxjGf',
  state: BUYER_CHANNEL_STATES.RETURNING,
  usedAtomic: '250000',
  depositAtomic: '1000000',
  depositPending: false,
  refundSettled: false,
  expiresAt: 10_000_000,
  returnsAtomic: '750000',
  withdrawDelaySeconds: 900,
  legacy: false,
  withdrawRequested: false,
  models: ['qwen3-0.6b'],
  closedAt: null,
};
const LIST = { channels: [ROW], solLamports: '5000' };

void test('a list says whether its reading is an earlier one', () => {
  const list = { ...LIST, reused: true };
  assert.deepEqual(parseDesktopChannels(list), list);
  assert.equal(parseDesktopChannels({ ...LIST, reused: false }), null);
});

void test('the channel list parses every listed state and refuses anything malformed', () => {
  assert.deepEqual(parseDesktopChannels(LIST), LIST);
  for (const state of Object.values(BUYER_CHANNEL_STATES))
    assert.equal(
      parseDesktopChannels({ channels: [{ ...ROW, state }], solLamports: null })
        ?.channels[0]?.state,
      state,
    );
  const opening = {
    ...ROW,
    channelId: '',
    state: BUYER_CHANNEL_STATES.OPENING,
    depositPending: true,
  };
  assert.deepEqual(
    parseDesktopChannels({ channels: [opening], solLamports: null }),
    { channels: [opening], solLamports: null },
  );
  const uncertain = { ...ROW, returnsAtomic: null };
  assert.equal(
    parseDesktopChannels({ channels: [uncertain], solLamports: null })
      ?.channels[0]?.returnsAtomic,
    null,
  );
  for (const bad of [
    null,
    { channels: [ROW] },
    { ...LIST, extra: 1 },
    { ...LIST, solLamports: -1 },
    { ...LIST, channels: [{ ...ROW, state: 'gone' }] },
    { ...LIST, channels: [{ ...ROW, usedAtomic: '2000000' }] },
    { ...LIST, channels: [{ ...ROW, returnsAtomic: '2000000' }] },
    { ...LIST, channels: [{ ...ROW, sellerNodeId: 'xyz' }] },
    { ...LIST, channels: [{ ...ROW, seller: 'not an address' }] },
    { ...LIST, channels: [{ ...ROW, legacy: 'no' }] },
    { ...LIST, channels: [{ ...ROW, withdrawRequested: 'no' }] },
    { ...LIST, channels: [{ ...ROW, models: 'qwen3-0.6b' }] },
    { ...LIST, channels: [{ ...ROW, models: [''] }] },
    { ...LIST, channels: [{ ...ROW, models: ['a', 'a'] }] },
    { ...LIST, channels: [{ ...ROW, models: ['x'.repeat(129)] }] },
    {
      ...LIST,
      channels: [
        { ...ROW, models: Array.from({ length: 9 }, (_, i) => 'm' + i) },
      ],
    },
    { ...LIST, channels: [{ ...ROW, closedAt: -1 }] },
    { ...LIST, channels: [{ ...ROW, withdrawDelaySeconds: -1 }] },
    { ...LIST, channels: [{ ...ROW, withdrawDelaySeconds: '900' }] },
    { ...LIST, channels: [{ ...ROW, note: 'x' }] },
    {
      ...LIST,
      channels: Array.from(
        { length: DESKTOP_CHANNELS.MAX_CHANNELS + 1 },
        () => ROW,
      ),
    },
  ])
    assert.equal(parseDesktopChannels(bad), null);
});

void test('only the main frame lists channels with the balance it shows, and a failure lists nothing', async () => {
  let accepted = true;
  let fail = false;
  const failed: string[] = [];
  const asked: unknown[] = [];
  const handlers = channelListHandlers({
    accepts: () => accepted,
    async list(read) {
      asked.push(read);
      if (fail) throw new Error('synthetic canary');
      return LIST;
    },
    failed: (phase) => failed.push(phase),
  });
  const event = { sender: {}, senderFrame: {} };
  assert.deepEqual(await handlers.list(event, []), LIST);
  const reads = Object.values(CHANNEL_SCAN).flatMap((scan) => [
    { scan, shown: null },
    { scan, shown: '25' },
  ]);
  for (const read of reads)
    assert.deepEqual(await handlers.list(event, [read]), LIST);
  const lastReading = { scan: CHANNEL_SCAN.REUSE, shown: null };
  assert.deepEqual(asked, [lastReading, ...reads]);
  const bad = [
    ['25'],
    [null],
    [{ scan: 'extra', shown: null }],
    [{ scan: CHANNEL_SCAN.USUAL }],
    [{ scan: CHANNEL_SCAN.USUAL, shown: 25 }],
    [lastReading, 'extra'],
  ];
  for (const args of bad) assert.equal(await handlers.list(event, args), null);
  assert.equal(asked.length, 1 + reads.length);
  assert.equal(failed.splice(0).length, bad.length);
  fail = true;
  assert.equal(await handlers.list(event, []), null);
  assert.deepEqual(failed, [CHANNEL_LIST_PHASES.LIST]);
  fail = false;
  accepted = false;
  assert.equal(await handlers.list(event, []), null);
  assert.deepEqual(failed, [CHANNEL_LIST_PHASES.LIST]);
});

void test('the channel list reads the buyer pool of the selected network home', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyb-desktop-channels-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  assert.deepEqual(
    await desktopChannelList({
      environment: { GYBLOS_HOME: home },
      now: () => 0,
      solLamports: async () => '7000',
      requested: async () => new Set(),
      reading: async () => ({
        found: { wallet: null, channels: [], returned: [] },
        reused: false,
      }),
    }),
    { channels: [], solLamports: '7000', elsewhere: [], wallet: null },
  );
  assert.deepEqual(
    await desktopChannelList({
      environment: { GYBLOS_HOME: home },
      now: () => 0,
      solLamports: () => Promise.reject(new Error('synthetic canary')),
      requested: async () => new Set(),
      reading: async () => ({
        found: { wallet: null, channels: [], returned: [] },
        reused: false,
      }),
    }),
    { channels: [], solLamports: null, elsewhere: [], wallet: null },
  );
});

void test('a closed channel can return more than its first deposit, and an open one cannot', () => {
  const recharged = {
    ...ROW,
    state: BUYER_CHANNEL_STATES.CLOSED,
    returnsAtomic: '2000000',
  };
  const channels = [ROW, recharged];
  assert.deepEqual(
    parseDesktopChannels({ ...LIST, channels })?.channels,
    channels,
  );
  assert.equal(
    parseDesktopChannels({
      ...LIST,
      channels: [{ ...recharged, state: BUYER_CHANNEL_STATES.OPEN }],
    }),
    null,
  );
});
