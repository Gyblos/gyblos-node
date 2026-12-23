import assert from 'node:assert/strict';
import test from 'node:test';

import type { ChainTx, ChainTxKind } from '@gyblos/explorer/chain-txs-shape';
import {
  channelStory,
  channelTitle,
  elapsedText,
} from '@gyblos/explorer/channel-page';
import { channelHref } from '@gyblos/explorer/config';

const AT = Date.UTC(2026, 11, 20, 12);
const MINUTE = 60_000;
const CHANNEL = 'CQ3znZDWsSH6unNaov2aizowCueQPFozRUyRrMuyuJde';
const tx = (
  kind: ChainTxKind,
  minutes: number | null,
  amount: bigint | null,
  extra: Partial<ChainTx> = {},
): ChainTx => ({
  signature: '5'.repeat(87),
  instructionIndex: 0,
  slot: 100 + (minutes ?? 0),
  blockTime: minutes === null ? null : AT + minutes * MINUTE,
  kind,
  channel: CHANNEL,
  recipients: ['Seller', 'Treasury'],
  amount,
  split: null,
  batched: false,
  ...extra,
});
const split = (paidOut: bigint, fees: bigint, refunded: bigint) => ({
  paidOut,
  gyblosFees: fees,
  programTreasury: 0n,
  refunded,
  channels: 1,
  unclassified: 0n,
});
const open = tx('open', 0, 1_000_000n);
const settle = tx('settle_and_seal', 27, 222n);
const payout = tx('distribute', 27, 213n, { split: split(213n, 9n, 999_778n) });
const newestFirst = (...steps: ChainTx[]) => steps.reverse();

void test('a channel page lives at its own address', () => {
  assert.equal(channelHref(CHANNEL), `/channels/${CHANNEL}`);
});

void test('a paid channel reads from the deposit to the payout with its split', () => {
  const story = channelStory(newestFirst(open, settle, payout));
  assert.deepEqual(
    story.steps.map(({ tx: { kind }, elapsed }) => [kind, elapsed]),
    [
      ['open', null],
      ['settle_and_seal', 27 * MINUTE],
      ['distribute', 0],
    ],
  );
  assert.equal(channelTitle(story), '$0.000222 spent of $1.00');
  assert.equal(story.split?.deposited, 1_000_000n);
});

void test('a channel closed without use says nothing was spent', () => {
  const story = channelStory(
    newestFirst(
      open,
      tx('settle_and_seal', 5, 0n),
      tx('distribute', 5, 0n, { split: split(0n, 0n, 1_000_000n) }),
    ),
  );
  assert.equal(channelTitle(story), 'Nothing spent of $1.00');
});

void test('an open channel shows its deposits and what was settled so far, never an amount spent', () => {
  assert.equal(channelTitle(channelStory([open])), '$1.00 deposited');
  const topped = [open, tx('top_up', 3, 500_000n)];
  assert.equal(
    channelTitle(channelStory(newestFirst(...topped))),
    '$1.50 deposited',
  );
  const settled = [...topped, tx('settle', 9, 250_000n)];
  assert.equal(
    channelTitle(channelStory(newestFirst(...settled))),
    '$0.25 settled of $1.50',
  );
});

void test('unknown amounts stay unknown', () => {
  assert.equal(channelTitle(channelStory([payout])), 'Payment channel');
  assert.equal(
    channelTitle(
      channelStory(newestFirst(open, tx('settle_and_seal', 9, null))),
    ),
    '$1.00 deposited',
  );
  const undated = channelStory(newestFirst(open, tx('settle', null, 1n)));
  assert.equal(undated.steps[1]?.elapsed, null);
});

void test('a payout shared with other channels shows no amount on this one', () => {
  const shared = tx('distribute', 9, 2_900_000n, {
    split: { ...split(2_900_000n, 0n, 100_000n), channels: 3 },
  });
  const batched = tx('distribute', 9, null, { batched: true });
  const rent = tx('reclaim', 9, 7n, {
    split: { ...split(0n, 0n, 0n), channels: 2 },
  });
  for (const step of [shared, batched, rent])
    assert.deepEqual(
      channelStory(newestFirst(open, settle, step)).steps.map(
        ({ tx: { kind }, amount, several }) => [kind, amount, several],
      ),
      [
        ['open', 1_000_000n, false],
        ['settle_and_seal', 222n, false],
        [step.kind, null, true],
      ],
    );
  const story = channelStory(newestFirst(open, settle, shared));
  assert.equal(channelTitle(story), '$0.000222 spent of $1.00');
  assert.equal(story.split, null);
});

void test('rent returned in one transaction with other channels keeps its unknown amount', () => {
  const rent = tx('reclaim', 9, null, { batched: true });
  const [step] = channelStory(newestFirst(rent)).steps;
  assert.deepEqual([step?.amount, step?.several], [null, false]);
});

void test('a payout that covers only part of the deposit draws no split', () => {
  const part = tx('distribute', 9, 96n, { split: split(96n, 4n, 0n) });
  assert.equal(channelStory(newestFirst(open, part)).split, null);
});

void test('the time between two steps reads in the largest useful unit', () => {
  const hour = 60 * MINUTE;
  assert.deepEqual(
    [
      0,
      29_000,
      MINUTE,
      27 * MINUTE,
      hour,
      3 * hour + 4 * MINUTE,
      24 * hour,
      60 * hour,
    ].map(elapsedText),
    [
      '< 1 min',
      '< 1 min',
      '1 min',
      '27 min',
      '1 h',
      '3 h 4 min',
      '1 day',
      '2 days',
    ],
  );
});
