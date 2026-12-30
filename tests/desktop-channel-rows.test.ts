import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import { NO_SPENDING_CAP_ATOMIC } from '@gyblos/config/batch-session';
import {
  CHANNEL_COPY,
  channelCloseMessage,
} from '@gyblos/desktop/channel-copy';
import {
  CHANNEL_VIEW,
  channelEnds,
  channelHoldings,
  channelModels,
  channelSettingsSummary,
  channelsOverview,
  channelsOverviewView,
  channelSummary,
  channelTag,
  channelView,
  hasOpeningChannel,
  openChannelsAtomic,
  openingChannelsAtomic,
  sellerFingerprintHex,
  visibleChannels,
} from '@gyblos/desktop/channel-rows';
import {
  CHANNEL_CLOSE_OUTCOME,
  type DesktopChannel,
} from '@gyblos/desktop/channels-model';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';
import type { ChannelCloseFailure } from '@gyblos/protocol/buyer-api';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

const NOW = 100_000_000;
const MINUTE = 60_000;
const row = (patch: Partial<DesktopChannel> = {}): DesktopChannel => ({
  sellerNodeId: 'ab'.repeat(32),
  seller: 'BcCTMCyWh1GHxKTfavFh5tTJ1pRNwtkdiRnXH78MDEb',
  channelId: '4a1MyY9afvdYYH3Ybqb82aNyYyH3D53zM4RcRVHzxjGf',
  state: BUYER_CHANNEL_STATES.OPEN,
  usedAtomic: '250000',
  depositAtomic: '1000000',
  depositPending: false,
  refundSettled: false,
  expiresAt: NOW + 42 * MINUTE,
  returnsAtomic: '750000',
  withdrawDelaySeconds: 900,
  legacy: false,
  withdrawRequested: false,
  models: [],
  closedAt: null,
  ...patch,
});
const NONE = {
  closing: new Set<string>(),
  noAnswer: new Map<string, number>(),
};

void test('a returning channel needs SOL only when the wallet holds less than the network fee', () => {
  const returning = row({ state: BUYER_CHANNEL_STATES.RETURNING });
  assert.equal(channelView(returning, NONE, '9999'), CHANNEL_VIEW.NEEDS_SOL);
  assert.equal(channelView(returning, NONE, '10000'), CHANNEL_VIEW.RETURNING);
  assert.equal(channelView(returning, NONE, null), CHANNEL_VIEW.RETURNING);
  assert.equal(channelView(row(), NONE, '0'), CHANNEL_VIEW.OPEN);
});

void test('a close in flight shows Closing, and a seller with no answer shows the automatic return until the channel closes', () => {
  const id = row().channelId;
  const closing = { ...NONE, closing: new Set([id]) };
  assert.equal(channelView(row(), closing, null), CHANNEL_VIEW.CLOSING);
  const noAnswer = { ...NONE, noAnswer: new Map([[id, 15]]) };
  assert.equal(channelView(row(), noAnswer, null), CHANNEL_VIEW.NO_ANSWER);
  assert.equal(
    channelView(row({ state: BUYER_CHANNEL_STATES.CLOSED }), noAnswer, null),
    CHANNEL_VIEW.CLOSED,
  );
});

void test('a returning channel short of SOL shows Needs SOL even while the seller gave no answer', () => {
  const returning = row({ state: BUYER_CHANNEL_STATES.RETURNING });
  const noAnswer = { ...NONE, noAnswer: new Map([[returning.channelId, 15]]) };
  assert.equal(channelView(returning, noAnswer, '0'), CHANNEL_VIEW.NEEDS_SOL);
  assert.equal(
    channelView(returning, noAnswer, '10000'),
    CHANNEL_VIEW.NO_ANSWER,
  );
});

void test('a channel whose wallet withdraw was already requested needs SOL for only the last transaction', () => {
  const requested = row({
    state: BUYER_CHANNEL_STATES.RETURNING,
    withdrawRequested: true,
  });
  assert.equal(channelView(requested, NONE, '5000'), CHANNEL_VIEW.RETURNING);
  assert.equal(channelView(requested, NONE, '4999'), CHANNEL_VIEW.NEEDS_SOL);
});

void test('every channel state reads with the approved wording and progress spinner', () => {
  const tag = (view: ReturnType<typeof channelView>, patch = {}) =>
    channelTag(row(patch), view, 15);
  assert.deepEqual(tag(CHANNEL_VIEW.OPENING), {
    tone: 'info',
    text: 'Opening',
    busy: true,
  });
  assert.equal(tag(CHANNEL_VIEW.OPEN).text, 'Open');
  assert.equal(tag(CHANNEL_VIEW.RECHARGING).text, 'Recharging');
  assert.equal(tag(CHANNEL_VIEW.EXPIRING).text, 'Ends soon');
  assert.equal(tag(CHANNEL_VIEW.EXPIRED).text, 'Returns 0.75 USDC soon');
  assert.equal(tag(CHANNEL_VIEW.RETURNING).text, 'Returning 0.75 USDC');
  assert.equal(tag(CHANNEL_VIEW.RETURNING).busy, true);
  assert.equal(tag(CHANNEL_VIEW.CLOSED).text, 'Returned 0.75 USDC');
  for (const [patch, text] of [
    [{ returnsAtomic: '0', usedAtomic: '1000000' }, 'Closed, all used'],
    [{ returnsAtomic: null }, CHANNEL_COPY.returnedUnknown],
  ] as const)
    assert.equal(tag(CHANNEL_VIEW.CLOSED, patch).text, text);
  assert.equal(tag(CHANNEL_VIEW.UNCERTAIN).text, 'Checking last payment');
  assert.equal(tag(CHANNEL_VIEW.UNCERTAIN, { returnsAtomic: null }).busy, true);
  assert.equal(
    tag(CHANNEL_VIEW.NEEDS_SOL).text,
    'Needs SOL to return 0.75 USDC',
  );
  assert.equal(tag(CHANNEL_VIEW.NEEDS_SOL).busy, false);
  assert.equal(tag(CHANNEL_VIEW.CLOSING).text, 'Closing…');
  assert.equal(
    tag(CHANNEL_VIEW.NO_ANSWER).text,
    'No answer, 0.75 USDC back in about 15 min',
  );
});

void test('ends reads ahead, ended or closed, and returned channels hide after 24 hours', () => {
  assert.equal(channelEnds(row(), NOW), 'in 42 min');
  assert.equal(
    channelEnds(row({ expiresAt: NOW + 90 * MINUTE }), NOW),
    'in 1 h',
  );
  assert.equal(
    channelEnds(
      row({ state: BUYER_CHANNEL_STATES.EXPIRED, expiresAt: NOW - 3 * MINUTE }),
      NOW,
    ),
    'Ended 3 min ago',
  );
  const closed = row({
    state: BUYER_CHANNEL_STATES.CLOSED,
    expiresAt: NOW - 30 * 60 * MINUTE,
    closedAt: NOW,
  });
  assert.equal(channelEnds(closed, NOW), 'Closed just now');
  assert.equal(
    channelEnds({ ...closed, closedAt: NOW - 95 * MINUTE }, NOW),
    'Closed 1 h ago',
  );
  assert.equal(
    channelEnds(
      { ...closed, closedAt: null, expiresAt: NOW - 5 * MINUTE },
      NOW,
    ),
    'Closed 5 min ago',
  );
  const old = { ...closed, closedAt: NOW - 24 * 60 * MINUTE - 1 };
  const recent = { ...closed, closedAt: NOW - 24 * 60 * MINUTE };
  const stale = row({
    state: BUYER_CHANNEL_STATES.EXPIRED,
    expiresAt: NOW - 2 * 24 * 60 * MINUTE,
  });
  assert.deepEqual(visibleChannels([old, recent, stale], NOW), [recent, stale]);
});

void test('the summary counts live channels and what they hold for sellers', () => {
  assert.equal(channelSummary([], 5), 'No open channels, up to 5 at once');
  assert.equal(
    channelSummary(
      [
        row(),
        row({ usedAtomic: '600000', returnsAtomic: '400000' }),
        row({ state: BUYER_CHANNEL_STATES.CLOSED }),
      ],
      5,
    ),
    '2 of 5 channels in use, 1.15 USDC held for sellers',
  );
});

void test('the Overview holds the deposit left in every live channel and names how many there are', () => {
  assert.deepEqual(channelHoldings([]), {
    count: 0,
    held: '0.00',
    channels: '0 channels',
  });
  assert.deepEqual(
    channelHoldings([
      row(),
      row({ state: BUYER_CHANNEL_STATES.RETURNING, usedAtomic: '600000' }),
      row({ state: BUYER_CHANNEL_STATES.CLOSED }),
    ]),
    {
      count: 2,
      held: '1.15',
      channels: '2 channels',
    },
  );
  assert.equal(channelHoldings([row()]).channels, '1 channel');
  assert.equal(
    channelHoldings([row({ usedAtomic: '876544' })]).held,
    '0.123456',
  );
});

void test('the Overview channels row says how many channels are open and what they hold, or that none are', () => {
  assert.equal(channelsOverview([]), 'No open channels.');
  assert.equal(
    channelsOverview([row({ state: BUYER_CHANNEL_STATES.CLOSED })]),
    'No open channels.',
  );
  assert.equal(
    channelsOverview([row()]),
    '1 channel, 0.75 USDC held for sellers',
  );
  assert.equal(
    channelsOverview([
      row(),
      row({ state: BUYER_CHANNEL_STATES.EXPIRED, usedAtomic: '610000' }),
    ]),
    '2 channels, 1.14 USDC held for sellers',
  );
});

const READ = { solLamports: null, elsewhere: [] };
void test('the Overview card and row read Checking channels until a list arrives, and the shipped unavailable text when the list call failed first', () => {
  assert.deepEqual(channelsOverviewView(null, false), {
    held: null,
    detail: CHANNEL_COPY.checking,
    row: CHANNEL_COPY.checking,
  });
  assert.equal(CHANNEL_COPY.checking, 'Checking channels…');
  assert.deepEqual(channelsOverviewView(null, true), {
    held: null,
    detail: 'Not available yet',
    row: 'Not available yet',
  });
  assert.deepEqual(channelsOverviewView({ channels: [row()], ...READ }, true), {
    held: '0.75',
    detail: '1 channel',
    row: '1 channel, 0.75 USDC held for sellers',
  });
  assert.equal(
    channelsOverviewView({ channels: [], ...READ }, false).row,
    CHANNEL_COPY.noneOpen,
  );
  assert.equal(CHANNEL_COPY.noneOpen, 'No open channels.');
  assert.equal(CHANNEL_COPY.heldForSellers, ' USDC held for sellers');
});

void test('the model column shows the latest model used on the channel, how many more, and every name', async () => {
  const nodeId = 'ab'.repeat(32);
  const fingerprint = createHash('sha256').update(nodeId).digest('hex');
  assert.equal(await sellerFingerprintHex(nodeId), fingerprint);
  assert.deepEqual(channelModels(row()), null);
  assert.deepEqual(channelModels(row({ models: ['qwen3-0.6b'] })), {
    latest: 'qwen3-0.6b',
    more: '',
    names: 'qwen3-0.6b',
  });
  assert.deepEqual(
    channelModels(row({ models: ['gpt-oss-120b', 'qwen3-0.6b', 'gemma3'] })),
    {
      latest: 'gpt-oss-120b',
      more: '+2',
      names: 'gpt-oss-120b, qwen3-0.6b, gemma3',
    },
  );
});

void test('the channel settings line names the limit, the choice and the continue limit', () => {
  assert.equal(channelSettingsSummary(undefined), undefined);
  assert.equal(
    channelSettingsSummary({
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
      continueBudgetAtomic: '2000000',
      maxChannels: 5,
    }),
    'Up to 5 at once, Continue with the same seller, 2.00 USDC continue limit, managed in Settings',
  );
  assert.equal(
    channelSettingsSummary({
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
      continueBudgetAtomic: NO_SPENDING_CAP_ATOMIC,
      maxChannels: 5,
    }),
    'Up to 5 at once, Continue with the same seller, managed in Settings',
  );
  assert.equal(
    channelSettingsSummary({
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.STOP,
      continueBudgetAtomic: null,
      maxChannels: 3,
    }),
    'Up to 3 at once, Stop: only use my open channels, managed in Settings',
  );
});

void test('each refused close reads with its own reason and the approved text stays for an unavailable seller', () => {
  const failed = (code: ChannelCloseFailure) =>
    channelCloseMessage({ outcome: CHANNEL_CLOSE_OUTCOME.FAILED, code });
  const texts = [
    failed(SESSION_CODES.BUSY),
    failed(SESSION_CODES.UNVERIFIED),
    failed(SESSION_CODES.OPENING_PENDING),
    failed(SESSION_CODES.INVALID),
    channelCloseMessage({ outcome: CHANNEL_CLOSE_OUTCOME.NOT_RUNNING }),
    channelCloseMessage(null),
  ];
  assert.equal(new Set(texts).size, texts.length);
  assert.equal(failed(SESSION_CODES.UNAVAILABLE), CHANNEL_COPY.closeFailed);
  assert.equal(channelCloseMessage(null), CHANNEL_COPY.closeFailed);
  for (const text of texts) assert.doesNotMatch(text, /gyblos |`/);
});

void test('the open-channel amount is the same sum Billing shows, without closed or opening channels', () => {
  const rows = [
    row({ depositAtomic: '2000000', usedAtomic: '500000' }),
    row({
      channelId: '',
      state: BUYER_CHANNEL_STATES.OPENING,
      depositPending: true,
      depositAtomic: '1000000',
      usedAtomic: '0',
    }),
    row({
      state: BUYER_CHANNEL_STATES.CLOSED,
      depositAtomic: '9000000',
      usedAtomic: '0',
      closedAt: NOW,
    }),
  ];
  assert.equal(openChannelsAtomic(rows), 1500000n);
  assert.equal(channelHoldings(rows).held, '1.50');
});

void test('an opening whose deposit is not confirmed on chain stays listed but is not held, even after its terms expired', () => {
  const opening = row({
    state: BUYER_CHANNEL_STATES.OPENING,
    depositPending: true,
    depositAtomic: '1000000',
    usedAtomic: '0',
    returnsAtomic: '1000000',
    expiresAt: NOW - MINUTE,
  });
  const open = row({ depositAtomic: '1000000', usedAtomic: '250000' });
  assert.equal(openChannelsAtomic([opening]), 0n);
  assert.equal(openChannelsAtomic([open, opening]), 750000n);
  assert.equal(openingChannelsAtomic([opening]), 1000000n);
  assert.equal(openingChannelsAtomic([open, opening]), 1000000n);
  assert.equal(openingChannelsAtomic([open]), 0n);
});

void test('a deposit that already came back is neither opening nor in open channels', () => {
  const returned = row({ depositPending: true, refundSettled: true });
  assert.equal(openingChannelsAtomic([returned]), 0n);
  assert.equal(openChannelsAtomic([returned]), 0n);
});

void test('an uncertain request whose first payment is not recorded is not held, while a channel whose first payment is recorded still is', () => {
  const pending = row({
    state: BUYER_CHANNEL_STATES.UNCERTAIN,
    depositPending: true,
    usedAtomic: '0',
    returnsAtomic: null,
  });
  const accepted = row({
    state: BUYER_CHANNEL_STATES.UNCERTAIN,
    depositPending: false,
    usedAtomic: '250000',
    returnsAtomic: null,
  });
  assert.equal(openChannelsAtomic([pending]), 0n);
  assert.equal(openChannelsAtomic([accepted]), 750000n);
});

void test('an opening channel is pending in the pool; a channel that is only open is not', () => {
  assert.equal(
    hasOpeningChannel([
      row(),
      row({ state: BUYER_CHANNEL_STATES.OPENING, depositPending: true }),
    ]),
    true,
  );
  assert.equal(
    hasOpeningChannel([row(), row({ state: BUYER_CHANNEL_STATES.CLOSED })]),
    false,
  );
  assert.equal(hasOpeningChannel([]), false);
});
