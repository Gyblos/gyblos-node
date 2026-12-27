import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  ExpiredFundedQuoteError,
  UnopenedQuoteError,
} from '@gyblos/node/batch-buyer';
import { BATCH_METHODS } from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  OPENING_STATUS,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { batchPrepareFixture } from './support/batch-prepare';

const LEFT = BATCH_SESSION_DEFAULTS.openingQuoteMs;

for (const { title, run } of [
  {
    title: 'a question',
    run: 'execute',
  },
  {
    title: 'a channel opened when picking a seller',
    run: 'open',
  },
] as const)
  void test(`${title} asks for a new quote before it signs a deposit that the seller could not send in time`, async (t) => {
    const f = await batchPrepareFixture(async () => OPENING_STATUS.ABSENT);
    t.after(f.close);
    const sent: string[] = [];
    f.intercept(async (...args) => {
      sent.push(args[0].method);
      return f.service.exchange(...args);
    });
    const ending = await f.offers.quote(1);
    f.rig.time(ending.offer.expiresAt - LEFT + 1);
    await assert.rejects(
      run === 'open'
        ? f.buyer.open(ending)
        : f.buyer.execute(ending, f.offers.input),
      (error: unknown) =>
        error instanceof UnopenedQuoteError &&
        error.code === PAID_EXECUTION_CODES.EXPIRED,
    );
    const { state, channelId } = f.rig.buyer.snapshot();
    assert.deepEqual(
      { state, channelId },
      { state: SESSION_STATES.OPENING, channelId: '' },
    );
    assert.equal(sent.includes(BATCH_METHODS.OPEN), false);
    assert.equal(f.pendingOpening(), false);
    assert.deepEqual(f.rig.calls, []);
  });

void test('a quote with enough time left opens the channel, and once it has paid an answer a quote about to end still serves', async (t) => {
  const f = await batchPrepareFixture(async () => OPENING_STATUS.PRESENT);
  t.after(f.close);
  const first = await f.offers.quote(1);
  f.rig.time(first.offer.expiresAt - LEFT);
  assert.equal((await f.buyer.execute(first, f.offers.input)).text, 'ok!');
  const second = await f.offers.quote(2);
  f.rig.time(second.offer.expiresAt - 1);
  assert.equal((await f.buyer.execute(second, f.offers.input)).text, 'ok!');
  assert.deepEqual(f.rig.calls, ['deposit']);
});

void test('a new quote about to end still serves a channel whose deposit landed and that has charged nothing', async (t) => {
  const f = await batchPrepareFixture(async () => OPENING_STATUS.PRESENT);
  t.after(f.close);
  const first = await f.offers.quote(1);
  f.intercept(async (...args) => {
    const response = await f.service.exchange(...args);
    if (args[0].method === BATCH_METHODS.OPEN)
      f.rig.time(first.offer.expiresAt + 1);
    return response;
  });
  await assert.rejects(
    f.buyer.execute(first, f.offers.input),
    ExpiredFundedQuoteError,
  );
  f.intercept(undefined);
  assert.equal(f.rig.buyer.snapshot().cumulativeAtomic, '0');
  const second = await f.offers.quote(2);
  f.rig.time(second.offer.expiresAt - LEFT / 2);
  assert.equal((await f.buyer.execute(second, f.offers.input)).text, 'ok!');
  assert.deepEqual(f.rig.calls, ['deposit']);
});
