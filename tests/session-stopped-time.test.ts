import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SELLER_LONG_REQUESTS } from '@gyblos/config/batch-session';
import { SELLER_ENGINE_FAILURE } from '@gyblos/node/constants';
import {
  createLongRequestBudget,
  observeOutput,
} from '@gyblos/node/seller-long-requests';
import {
  BATCH_METHODS,
  BatchChannelError,
} from '@gyblos/protocol/batch-channel';
import { BATCH_STREAM } from '@gyblos/protocol/batch-stream';
import { ENGINE_ERROR_CODES } from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchStreamFixture } from './support/batch-stream-fixture';

const HALF_MINUTE = 30_000;

async function stopBudget() {
  const { request } = await batchStreamFixture();
  assert.ok(request.method === BATCH_METHODS.EXECUTE);
  const { requestId, channelId } = request.params;
  let now = 0;
  const budget = createLongRequestBudget(true, () => now);
  const ask = (peer = 'buyer') => {
    const question = budget.admit(request, peer);
    assert.ok(question);
    return question;
  };
  return {
    ask,
    pass: (ms: number) => {
      now += ms;
    },
    stop(ms: number) {
      const question = ask();
      now += ms;
      question.stopped();
    },
    approve: () => budget.approved('buyer', requestId, channelId),
  };
}

void test('a person who stops a slow question now and then keeps being served', async () => {
  const { ask, pass, stop } = await stopBudget();
  for (let index = 0; index < 36; index++) {
    stop(1.5 * HALF_MINUTE);
    pass(8.5 * HALF_MINUTE);
  }
  ask();
});

void test('stopped and cut questions share one limit, and an approval frees only its own', async () => {
  const { ask, stop, approve } = await stopBudget();
  const exhausted = { code: PAID_EXECUTION_CODES.BUDGET_EXHAUSTED };
  stop(SELLER_LONG_REQUESTS.unpaidBudgetMs - 2 * HALF_MINUTE);
  ask().unpaid();
  assert.throws(ask, exhausted);
  approve();
  stop(HALF_MINUTE);
  ask();
  stop(HALF_MINUTE);
  assert.throws(ask, exhausted);
  ask('other');
});

void test('a clock that goes back during a stopped question gives no time back', async () => {
  const { ask, stop } = await stopBudget();
  stop(SELLER_LONG_REQUESTS.unpaidBudgetMs - HALF_MINUTE);
  stop(-2 * HALF_MINUTE);
  stop(HALF_MINUTE);
  assert.throws(ask, { code: PAID_EXECUTION_CODES.BUDGET_EXHAUSTED });
});

for (const published of [true, false])
  void test(`an answer the seller's engine got wrong ${published ? 'after' : 'before'} text counts as unpaid work`, async () => {
    const output = observeOutput(async () => {}, undefined, false);
    if (published) await output.onDelta?.('aa', BATCH_STREAM.events.DELTA);
    const failure = Object.defineProperty(
      new BatchChannelError(PAID_EXECUTION_CODES.ENGINE),
      SELLER_ENGINE_FAILURE,
      { value: ENGINE_ERROR_CODES.INVALID_RESPONSE },
    );
    const { signal } = new AbortController();
    assert.equal(
      output.cut(failure, signal, undefined) ||
        output.stopped(failure, undefined),
      true,
    );
  });

for (const [code, long, published, counts] of [
  [PAID_EXECUTION_CODES.TIMEOUT, true, false, true],
  [PAID_EXECUTION_CODES.TIMEOUT, false, true, true],
  [PAID_EXECUTION_CODES.TIMEOUT, false, false, false],
  [PAID_EXECUTION_CODES.INTERNAL, true, true, false],
  [SESSION_CODES.UNAVAILABLE, true, true, false],
  [SESSION_CODES.BUSY, true, true, false],
] as const)
  void test(`${code} on a ${long ? 'long' : 'short'} question ${published ? 'after' : 'before'} text ${counts ? 'counts' : 'never counts'}`, async () => {
    const output = observeOutput(async () => {}, undefined, long);
    if (published) await output.onDelta?.('aa', BATCH_STREAM.events.DELTA);
    assert.equal(
      output.cut(
        new BatchChannelError(code),
        new AbortController().signal,
        undefined,
      ),
      counts,
    );
  });
