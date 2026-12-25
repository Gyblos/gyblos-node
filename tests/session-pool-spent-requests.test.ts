import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { ClosedChannelQuoteError } from '@gyblos/node/batch-buyer';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import {
  PaymentSessionError,
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { closedChannelRig } from './support/closed-channel';

const REQUESTS = 2;

async function spentRequests(t: TestContext) {
  const { maxChannelRequests } = BATCH_SESSION_DEFAULTS;
  Object.assign(BATCH_SESSION_DEFAULTS, { maxChannelRequests: REQUESTS });
  t.after(() => Object.assign(BATCH_SESSION_DEFAULTS, { maxChannelRequests }));
  return closedChannelRig(t, REQUESTS);
}

void test('a question on a channel that holds all the requests it can closes it and is quoted again', async (t) => {
  const { f, ask, row, eligible } = await spentRequests(t);
  const { CONTINUE } = CHANNEL_WHEN_EXHAUSTED;
  assert.equal(await eligible(CONTINUE, true), null);
  await assert.rejects(ask(REQUESTS + 1), ClosedChannelQuoteError);
  const closed = await row();
  assert.equal(closed?.stored?.snapshot.state, SESSION_STATES.CLOSED);
  assert.equal(closed.requestId, null);
  assert.equal(closed.uncertain, false);
  assert.equal(
    closed.refundedAtomic,
    String(
      BigInt(closed.terms.depositAtomic) -
        BigInt(closed.stored.snapshot.cumulativeAtomic),
    ),
  );
  assert.equal(f.offers[0]!.generations(), REQUESTS);
});

void test('a question on a full channel is quoted again when the connection drops while its seller closes it', async (t) => {
  const { f, ask, row } = await spentRequests(t);
  const seller = f.a.seller();
  const close = seller.close.bind(seller);
  t.mock.method(seller, 'close', async () => {
    f.reset();
    return close();
  });
  await assert.rejects(ask(REQUESTS + 1), ClosedChannelQuoteError);
  assert.equal((await row())?.stored?.snapshot.state, SESSION_STATES.CLOSED);
  assert.equal(f.offers[0]!.generations(), REQUESTS);
});

void test('a question on a full channel waits for the chain only once when its seller cannot prove the close', async (t) => {
  const { f, ask, row } = await spentRequests(t);
  const { closedConfirmMs, maxOpeningConfirmMs } = BATCH_SESSION_DEFAULTS;
  t.after(() =>
    Object.assign(BATCH_SESSION_DEFAULTS, {
      closedConfirmMs,
      maxOpeningConfirmMs,
    }),
  );
  Object.assign(BATCH_SESSION_DEFAULTS, {
    closedConfirmMs: 500,
    maxOpeningConfirmMs: 4_000,
  });
  const close = t.mock.method(f.a.seller(), 'close', async () => {
    throw new PaymentSessionError(SESSION_CODES.UNVERIFIED);
  });
  const asked = performance.now();
  await assert.rejects(ask(REQUESTS + 1), { code: SESSION_CODES.CLOSED });
  assert.ok(performance.now() - asked < 4_000);
  assert.equal((await row())?.uncertain, false);
  close.mock.restore();
  await f.a.seller().close();
  await assert.rejects(ask(REQUESTS + 1), ClosedChannelQuoteError);
  assert.equal(f.offers[0]!.generations(), REQUESTS);
});

for (const closedFirst of [false, true])
  void test(`an API key keeps asking a seller whose channel holds all its requests, as when the deposit is spent (closed by the seller first: ${closedFirst})`, async (t) => {
    const { f, buyer, row, eligible } = await spentRequests(t);
    if (closedFirst) {
      await f.a.seller().close();
      await buyer.reconcileNow(f.a.terms.sellerNodeId, t.signal);
      assert.equal(
        (await row())?.stored?.snapshot.state,
        SESSION_STATES.CLOSED,
      );
    }
    const { ASK, CONTINUE } = CHANNEL_WHEN_EXHAUSTED;
    assert.equal(await eligible(CONTINUE), null);
    assert.equal(await eligible(ASK), SESSION_CODES.REPLACEMENT_REQUIRED);
  });

void test('a buyer that opens no channel is told that this one needs a replacement', async (t) => {
  const { eligible } = await spentRequests(t);
  assert.equal(
    await eligible(CHANNEL_WHEN_EXHAUSTED.STOP, true),
    SESSION_CODES.REPLACEMENT_REQUIRED,
  );
});
