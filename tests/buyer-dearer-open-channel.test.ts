import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as retiring from '@gyblos/buyer/session-retirement';
import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import { OVERBILLED_KINDS } from '@gyblos/node/constants';
import { UnsentChannelLimitError } from '@gyblos/protocol/payment-session';

import { askDearerMarket, DEARER_MOST } from './support/dearer-channel';

const SECOND = 1_000;

void test('a question uses the open channel of a dearer seller when the wallet cannot open one with the cheapest', async (t) => {
  for (const [anySeller, tried] of [
    [false, ['cheap', 'dear']],
    [true, ['dear']],
  ] as const) {
    const { asked, paid } = await askDearerMarket(t, {
      sellers: { cheap: 1, dear: 5 },
      open: ['dear'],
      anySeller,
    });
    assert.equal(await asked, 'dear');
    assert.deepEqual(paid, tried);
  }
});

void test('of several open channels, the question uses the cheapest', async (t) => {
  for (const sellers of [
    { cheap: 1, dearest: 9, dear: 5 },
    { cheap: 5, dearest: 5, dear: 3 },
  ]) {
    const { asked } = await askDearerMarket(t, {
      sellers,
      open: ['dearest', 'dear'],
    });
    assert.equal(await asked, 'dear');
  }
});

void test('an open channel within the first price is used before a dearer one that costs less in total', async (t) => {
  for (const open of [
    ['within', 'dear'],
    ['dear', 'within'],
  ]) {
    const { asked } = await askDearerMarket(t, {
      sellers: { cheap: 10, within: [8, 10], dear: [15, 1] },
      open,
    });
    assert.equal(await asked, 'within');
  }
});

void test('a dearer open channel is used within the highest price of the person, also after a cheaper seller was busy', async (t) => {
  const { asked, paid } = await askDearerMarket(t, {
    sellers: { first: 1, cheap: 1, dear: DEARER_MOST },
    open: ['dear'],
    busyQuestion: 'first',
  });
  assert.equal(await asked, 'dear');
  assert.deepEqual(paid, ['first', 'cheap', 'dear']);
});

void test('an open channel never takes a question above the highest price of the person', async (t) => {
  const { asked, paid } = await askDearerMarket(t, {
    sellers: { cheap: 1, dear: DEARER_MOST + 1 },
    open: ['dear'],
  });
  await assert.rejects(asked, InsufficientWalletBalanceError);
  assert.deepEqual(paid, ['cheap', 'cheap']);
});

void test('a seller that the person fixed or chose is never changed for a dearer one', async (t) => {
  for (const fixed of [
    { pinnedNodeId: 'cheap' },
    { pinnedNodeId: 'cheap', softPin: true },
    { chosen: true },
  ]) {
    const { asked, paid } = await askDearerMarket(t, {
      sellers: { cheap: 1, dear: 5 },
      open: ['dear'],
      ...fixed,
    });
    await assert.rejects(asked, InsufficientWalletBalanceError);
    assert.deepEqual(paid, ['cheap']);
  }
});

void test('the open channel of a paused seller, or of one that did not deliver, is never used for being open', async (t) => {
  const paused: retiring.RetirementState = {};
  retiring
    .overbilledPort(paused)
    .onOverbilled('dear', OVERBILLED_KINDS.IMPOSSIBLE);
  const undelivered: retiring.RetirementState = {};
  retiring.undeliveredPort(undelivered).onUndelivered('dear');
  for (const state of [paused, undelivered]) {
    const { asked, paid } = await askDearerMarket(t, {
      sellers: { cheap: 1, dear: 5 },
      open: ['dear'],
      state,
    });
    await assert.rejects(asked, InsufficientWalletBalanceError);
    assert.ok(!paid.includes('dear'));
  }
});

void test('a question waits a moment for a busy open channel at the first price instead of paying a dearer one', async (t) => {
  const { asked } = await askDearerMarket(t, {
    sellers: { cheap: 1, held: 1, dear: 5 },
    open: ['held', 'dear'],
    busyMs: { held: 3 * SECOND },
  });
  assert.equal(await asked, 'held');
});

void test('a question does not wait long for a cheaper open channel while a dearer one can answer', async (t) => {
  for (const [onBusy, most] of [
    ['reroute', 10 * SECOND],
    ['reject', 0],
  ] as const) {
    const { asked, waitedMs } = await askDearerMarket(t, {
      sellers: { cheap: 1, held: 1, dear: 5 },
      open: ['held', 'dear'],
      busyMs: { held: Number.POSITIVE_INFINITY },
      onBusy,
    });
    assert.equal(await asked, 'dear');
    assert.ok(waitedMs() <= most, `${onBusy}: ${waitedMs()} ms`);
  }
});

void test('a question does not wait for a busy open channel that is dearer than one it can use now', async (t) => {
  const { asked } = await askDearerMarket(t, {
    sellers: { cheap: 1, dearest: 9, dear: 5 },
    open: ['dearest', 'dear'],
    busyMs: { dearest: SECOND },
  });
  assert.equal(await asked, 'dear');
});

void test('a dearer open channel that is busy with another buyer takes the question at its turn', async (t) => {
  for (const anySeller of [false, true]) {
    const { asked } = await askDearerMarket(t, {
      sellers: { cheap: 1, dear: 5 },
      open: ['dear'],
      busyMs: { dear: 40 * SECOND },
      anySeller,
    });
    assert.equal(await asked, 'dear');
  }
});

void test('with any seller and a dearer open channel that stays busy, the answer asks to fund the wallet', async (t) => {
  for (const onBusy of ['reroute', 'reject']) {
    const { asked, paid } = await askDearerMarket(t, {
      sellers: { cheap: 1, dear: 5 },
      open: ['dear'],
      busyMs: { dear: Number.POSITIVE_INFINITY },
      anySeller: true,
      onBusy,
    });
    await assert.rejects(asked, InsufficientWalletBalanceError);
    assert.deepEqual(paid, []);
  }
});

void test('an open channel that cannot pay for the question does not hide a dearer one that can', async (t) => {
  for (const middle of [1, 3]) {
    const { asked } = await askDearerMarket(t, {
      sellers: { cheap: 1, middle, dear: 5 },
      open: ['middle', 'dear'],
      left: { middle: 1n },
    });
    assert.equal(await asked, 'dear');
  }
});

void test('a spent open channel that the empty wallet cannot replace does not hide a dearer one that can pay', async (t) => {
  const markets: Record<string, number>[] = [
    { cheap: 1, dear: 5 },
    { middle: 3, cheap: 1, dear: 5 },
  ];
  for (const sellers of markets) {
    const { asked } = await askDearerMarket(t, {
      sellers,
      open: Object.keys(sellers),
      left: { cheap: 1n, middle: 1n },
    });
    assert.equal(await asked, 'dear');
  }
});

void test('a channel limit that is not about the wallet never raises the price', async (t) => {
  const { asked, paid } = await askDearerMarket(t, {
    sellers: { cheap: 1, dear: 5 },
    open: ['cheap', 'dear'],
    left: { cheap: 1n },
    capped: true,
  });
  await assert.rejects(asked, UnsentChannelLimitError);
  assert.deepEqual(paid, ['cheap']);
});

void test('when no open channel can pay for the question, the answer still asks to fund the wallet', async (t) => {
  const { asked } = await askDearerMarket(t, {
    sellers: { cheap: 1, dear: 5 },
    open: ['dear'],
    left: { dear: 1n },
  });
  await assert.rejects(asked, InsufficientWalletBalanceError);
});

void test('a dearer seller without an open channel never takes the question after an open one', async (t) => {
  for (const after of [
    { tooLong: 'dear' },
    { busyQuestion: 'dear', busyMs: { dear: 1 } },
  ]) {
    const { asked, paid } = await askDearerMarket(t, {
      sellers: { cheap: 1, dear: 5, other: 4 },
      open: ['dear'],
      funded: 'other',
      ...after,
    });
    await asked.catch(() => undefined);
    assert.ok(!paid.includes('other'), JSON.stringify(paid));
  }
});

void test('a dearer open channel answers at the level that was asked before a free seller answers without it', async (t) => {
  const { asked } = await askDearerMarket(t, {
    sellers: { cheap: 1, dear: 5, free: 0 },
    open: ['dear'],
  });
  assert.equal(await asked, 'dear');
});

void test('with on_busy wait, a wallet that runs short during the wait still leaves the question to a dearer open channel', async (t) => {
  for (const dear of [1, 5]) {
    const { asked, paid } = await askDearerMarket(t, {
      sellers: { cheap: 1, dear },
      open: ['dear'],
      busyQuestion: 'cheap',
      anySeller: true,
      onBusy: 'wait',
    });
    assert.equal(await asked, 'dear');
    assert.deepEqual(paid, ['cheap', 'dear']);
  }
});

for (const onBusy of ['reroute', 'wait'])
  void test(`a dearer seller that was busy is still paid only from its open channel (on_busy: ${onBusy})`, async (t) => {
    const { asked, paid, reuseOnly } = await askDearerMarket(t, {
      sellers: { cheap: 1, dear: 5 },
      open: ['dear'],
      busyQuestion: 'dear',
      waitable: true,
      onBusy,
    });
    assert.equal(await asked, 'dear');
    assert.deepEqual(paid.slice(-2), ['dear', 'dear']);
    assert.deepEqual(reuseOnly.slice(-2), [true, true]);
  });
