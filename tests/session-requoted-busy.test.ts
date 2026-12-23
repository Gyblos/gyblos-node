import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { requotedPaidAttempt } from '@gyblos/buyer/paid-attempt';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import {
  BUYER_BUSY_POLICIES,
  BUYER_ROUTING_CODES,
} from '@gyblos/core/constants';
import { ExpiredFundedQuoteError } from '@gyblos/node/batch-buyer';
import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-routing';
import {
  BATCH_METHODS,
  BatchChannelError,
} from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  endingPrice,
  failure,
  PRICE_ENDS,
  shown,
  type PriceEnd,
} from './support/ending-price';
import { priced } from './support/requote-fixtures';

const { BEFORE, ON_THE_WAY } = PRICE_ENDS;
const BUSY_TIMES = 3;

async function thenBusy(
  t: TestContext,
  ends: PriceEnd[],
  open: boolean,
  times = BUSY_TIMES,
  onBusy?: string,
) {
  const session = await endingPrice(
    t,
    false,
    ends,
    open,
    parseBuyerRoutingPolicy(onBusy && { onBusy }),
  );
  const seller = session.f.a.seller();
  const reserve = seller.reserve.bind(seller);
  const before = session.quotes();
  const met = { refused: 0 };
  t.mock.method(
    seller,
    'reserve',
    async (...args: Parameters<typeof reserve>) => {
      if (session.quotes() < before + 2 || met.refused === times)
        return reserve(...args);
      met.refused++;
      throw new BatchChannelError(PAID_EXECUTION_CODES.BUSY);
    },
  );
  return { session, met, answers: () => session.offer.generations() };
}

for (const open of [false, true])
  for (const end of [BEFORE, ON_THE_WAY]) {
    const who = open ? 'a returning buyer' : 'a new buyer';
    void test(`a question of ${who} whose price ends ${end}, and whose seller is then busy, waits its turn and is answered on the same channel`, async (t) => {
      const { session, met, answers } = await thenBusy(t, [end], open);
      const answered = answers();
      const key = await session.key();
      const { answer } = await session.ask({ permission: key.operation() });
      const { text, payment } = await answer;
      assert.equal(text, 'ok!');
      assert.equal(met.refused, BUSY_TIMES);
      assert.equal(answers(), answered + 1);
      assert.deepEqual(await key.state(), {
        blocked: false,
        reservedAtomic: '0',
        spentAtomic: payment?.expectedAtomic,
      });
      await session.oneOpenChannel();
    });
  }

void test('cancelling ends the wait for a busy seller after a new price at once, and holds nothing', async (t) => {
  const { session, met } = await thenBusy(t, [BEFORE], false, Infinity);
  const caller = new AbortController();
  const sellerWait = (waiting: boolean) => {
    if (waiting && met.refused === 2)
      setTimeout(() => caller.abort(new Error('left')), 50);
  };
  const key = await session.key();
  const { answer } = await session.ask({
    permission: key.operation(),
    signal: caller.signal,
    sellerWait,
  });
  assert.match(String(await failure(answer)), /left/);
  assert.equal(met.refused, 2);
  assert.equal((await key.state()).reservedAtomic, '0');
  await session.oneOpenChannel();
});

void test('a price that ends again after the wait for a busy seller ends the question', async (t) => {
  const { session, met, answers } = await thenBusy(t, [BEFORE], false, 1);
  const { a } = session.f;
  session.onDispatch(({ method }) => {
    if (met.refused && method === BATCH_METHODS.EXECUTE)
      a.time(a.now() + 30_001);
  });
  const { answer, dispatch } = await session.ask();
  const { code, neverSent } = shown(await failure(answer), dispatch);
  assert.deepEqual([code, neverSent], [SESSION_CODES.REQUEST_DECLINED, false]);
  assert.deepEqual([session.quotes(), met.refused, answers()], [2, 1, 0]);
  await session.oneOpenChannel();
});

void test('a buyer set to refuse busy sellers says that the seller is busy after a new price', async (t) => {
  const { session, met } = await thenBusy(
    t,
    [BEFORE],
    false,
    Infinity,
    BUYER_BUSY_POLICIES.REJECT,
  );
  const { answer } = await session.ask();
  const { code } = shown(await failure(answer));
  assert.equal(code, BUYER_ROUTING_CODES.BUSY);
  assert.equal(met.refused, 1);
  await session.oneOpenChannel();
});

void test('a channel that cannot cover the question after the wait for a busy seller still says so', async () => {
  const short = new InsufficientWalletBalanceError({
    required_atomic: '2',
    balance_atomic: '1',
    network: 'test-network',
    mint: 'test-mint',
    deposit_address: 'test-deposit-address',
  });
  const ends = [
    new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED),
    new UnsentSellerBusyError('seller-a', true),
    short,
  ];
  let waits = 0;
  await assert.rejects(
    requotedPaidAttempt(
      () => Promise.reject(ends.shift() ?? new Error('one attempt too many')),
      priced('first', '10', '20'),
      async () => priced('second', '10', '20'),
      undefined,
      async () => {
        waits++;
        return true;
      },
    ),
    (error: unknown) =>
      error instanceof InsufficientWalletBalanceError &&
      error.shortfall === short.shortfall,
  );
  assert.deepEqual([ends.length, waits], [0, 1]);
});
