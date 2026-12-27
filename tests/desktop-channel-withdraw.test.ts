import assert from 'node:assert/strict';
import test from 'node:test';

import { desktopChannelRetry } from '@gyblos/desktop/channels-close';
import type { RecoveryIntents } from '@gyblos/desktop/recovery-intents';
import { channelWithdraws } from '@gyblos/desktop/recovery-withdraw';
import type { BuyerChannelRow } from '@gyblos/node/buyer-channels';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';

const NOW = 50_000_000;
const CHANNEL = '4a1MyY9afvdYYH3Ybqb82aNyYyH3D53zM4RcRVHzxjGf';
const SIGNATURE =
  '5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW';

function harness(initial: RecoveryIntents) {
  let stored = initial;
  const scheduled: [number, string][] = [];
  const withdraws = channelWithdraws({
    intents: {
      read: async () => stored,
      async update(channelId, intent) {
        const { [channelId]: _old, ...rest } = stored;
        stored = intent ? { ...rest, [channelId]: intent } : rest;
      },
    },
    schedule: (at, channelId) => scheduled.push([at, channelId]),
    now: () => NOW,
  });
  return { withdraws, scheduled, stored: () => stored };
}

void test('a channel withdraw starts a new intent only when none is held', async () => {
  const { withdraws, scheduled, stored } = harness({});
  await withdraws.withdraw(CHANNEL);
  assert.deepEqual(stored(), { [CHANNEL]: { startedAt: NOW } });
  assert.deepEqual(scheduled, [[NOW, CHANNEL]]);
});

void test('a channel withdraw resumes a halted or finished intent and keeps its signature and request', async () => {
  for (const flag of [{ halted: true as const }, { done: true as const }]) {
    const { withdraws, scheduled, stored } = harness({
      [CHANNEL]: {
        startedAt: 7,
        signature: SIGNATURE,
        requested: true,
        ...flag,
      },
    });
    await withdraws.withdraw(CHANNEL);
    assert.deepEqual(stored(), {
      [CHANNEL]: { startedAt: 7, signature: SIGNATURE, requested: true },
    });
    assert.deepEqual(scheduled, [[NOW, CHANNEL]]);
  }
});

void test('a channel withdraw waits for a held intent that is not ready yet', async () => {
  const held = {
    startedAt: 7,
    readyAt: NOW + 60_000,
    requested: true as const,
  };
  const { withdraws, scheduled, stored } = harness({ [CHANNEL]: held });
  await withdraws.withdraw(CHANNEL);
  assert.deepEqual(stored(), { [CHANNEL]: held });
  assert.deepEqual(scheduled, [[NOW + 60_000, CHANNEL]]);
  assert.equal(await withdraws.retry(CHANNEL), false);
  assert.equal(scheduled.length, 1);
});

void test('a retry runs a ready intent now', async () => {
  const { withdraws, scheduled } = harness({
    [CHANNEL]: { startedAt: 7, readyAt: NOW, halted: true },
  });
  assert.equal(await withdraws.retry(CHANNEL), true);
  assert.deepEqual(scheduled, [[NOW, CHANNEL]]);
});

void test('the requested set lists only unfinished intents whose withdraw was requested', async () => {
  const other = '5b2MyY9afvdYYH3Ybqb82aNyYyH3D53zM4RcRVHzxjGf';
  const { withdraws } = harness({
    [CHANNEL]: { startedAt: 7, requested: true },
    [other]: { startedAt: 7, requested: true, done: true },
  });
  assert.deepEqual([...(await withdraws.requested())], [CHANNEL]);
});

void test('a channel retry runs only for a returning row that holds a channel', async () => {
  const row: BuyerChannelRow = {
    sellerNodeId: 'ab'.repeat(32),
    seller: 'BcCTMCyWh1GHxKTfavFh5tTJ1pRNwtkdiRnXH78MDEb',
    channelId: CHANNEL,
    state: BUYER_CHANNEL_STATES.RETURNING,
    usedAtomic: '250000',
    depositAtomic: '1000000',
    depositPending: false,
    refundSettled: false,
    expiresAt: 10_000_000,
    returnsAtomic: '750000',
    withdrawDelaySeconds: 900,
    legacy: false,
  };
  const asked: string[] = [];
  let ready = true;
  const retry = (rows: BuyerChannelRow[]) =>
    desktopChannelRetry({
      rows: async () => rows,
      retry: async (channelId) => {
        asked.push(channelId);
        return ready;
      },
    })(row.sellerNodeId);
  assert.equal(await retry([row]), true);
  ready = false;
  assert.equal(await retry([row]), false);
  assert.equal(
    await retry([{ ...row, state: BUYER_CHANNEL_STATES.OPEN }]),
    false,
  );
  assert.equal(await retry([{ ...row, channelId: '' }]), false);
  assert.equal(await retry([]), false);
  assert.deepEqual(asked, [CHANNEL, CHANNEL]);
});
