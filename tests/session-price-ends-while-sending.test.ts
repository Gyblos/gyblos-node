import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import {
  BUYER_BUSY_POLICIES,
  BUYER_ROUTING_CODES,
  SELLER_SELECTION_CODES,
} from '@gyblos/core/constants';
import { DeclinedChannelRequest } from '@gyblos/node/batch-buyer';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-routing';
import { desktopOpening } from '@gyblos/node/desktop-opening';
import {
  BATCH_METHODS,
  BatchChannelError,
} from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { BLOCK_TEXT } from './support/batch-block-product';
import {
  endingPrice,
  FAILS_AT,
  failure,
  PRICE_ENDS,
  shown,
  type PriceEnd,
} from './support/ending-price';

const { BEFORE, ON_THE_WAY } = PRICE_ENDS;
const DECLINED = {
  code: SESSION_CODES.REQUEST_DECLINED,
  neverSent: false,
  message:
    'The seller declined this request before charging you. You can send another message using this channel.',
};
const NOT_SENT = {
  code: PAID_EXECUTION_CODES.EXPIRED,
  neverSent: true,
  message:
    'The seller quote expired before payment. Refresh the listing and send your message again.',
};

for (const blocks of [false, true]) {
  const paid = blocks ? 'paid in parts' : 'paid whole';
  for (const end of [BEFORE, ON_THE_WAY]) {
    void test(`a question from the app whose price ends ${end} is answered on the same channel with a new price (${paid})`, async (t) => {
      const session = await endingPrice(t, blocks, [end]);
      const intent = await session.armed();
      const { answer } = await session.ask({ intent });
      assert.equal((await answer).text, blocks ? BLOCK_TEXT : 'ok!');
      assert.equal(session.quotes(), 2);
      assert.equal(session.offer.generations(), 2);
      const charged = await desktopOpening(process.env).reference(intent);
      assert.equal(charged?.requestId, '3'.padStart(32, '0'));
      await session.oneOpenChannel();
    });

    void test(`a question from an API key whose price ends ${end} is answered on the same channel and charged once (${paid})`, async (t) => {
      const session = await endingPrice(t, blocks, [end]);
      const key = await session.key();
      const permission = key.operation();
      const { answer } = await session.ask({ permission });
      const { payment } = await answer;
      assert.equal(session.quotes(), 2);
      assert.deepEqual(await key.state(), {
        blocked: false,
        reservedAtomic: '0',
        spentAtomic: payment?.expectedAtomic,
      });
      await session.oneOpenChannel();
    });
  }

  for (const [first, second, expected] of [
    [BEFORE, BEFORE, NOT_SENT],
    [BEFORE, ON_THE_WAY, DECLINED],
    [ON_THE_WAY, BEFORE, DECLINED],
    [ON_THE_WAY, ON_THE_WAY, DECLINED],
  ] satisfies [PriceEnd, PriceEnd, typeof NOT_SENT | typeof DECLINED][])
    void test(`when the price ends ${first} and the new one ends ${second}, the answer says ${expected.neverSent ? 'that it was not sent' : 'that nothing was charged'} (${paid})`, async (t) => {
      const session = await endingPrice(t, blocks, [first, second]);
      const key = await session.key();
      const permission = key.operation();
      const { answer, dispatch } = await session.ask({ permission });
      assert.deepEqual(shown(await failure(answer), dispatch), expected);
      permission.abandon();
      assert.equal(session.quotes(), 2);
      assert.equal(session.offer.generations(), 1);
      assert.deepEqual(await key.state(), {
        blocked: false,
        reservedAtomic: '0',
        spentAtomic: '0',
      });
      await session.oneOpenChannel();
      const next = await session.ask({ intent: await session.armed() });
      assert.equal((await next.answer).text, blocks ? BLOCK_TEXT : 'ok!');
      await session.oneOpenChannel();
    });
}

const unavailable = async () => {
  throw new FreeSelectionFailure({
    ok: false,
    code: SELLER_SELECTION_CODES.NO_CANDIDATES,
  });
};

for (const problem of ['the seller gives none', 'it is higher'] as const)
  for (const end of [BEFORE, ON_THE_WAY])
    void test(`a question whose price ends ${end} and gets no new price because ${problem} says what happened to it`, async (t) => {
      const session = await endingPrice(t, false, [end]);
      const { answer, dispatch } = await session.ask(
        {},
        problem === 'it is higher'
          ? () =>
              session.winner({
                prices: {
                  inputAtomicPerMtok: '9000000',
                  outputAtomicPerMtok: '9000000',
                },
              })
          : unavailable,
      );
      const view = shown(await failure(answer), dispatch);
      if (end === ON_THE_WAY) assert.deepEqual(view, DECLINED);
      else assert.equal(view.neverSent, true);
      await session.oneOpenChannel();
    });

for (const [end, expected] of [
  [BEFORE, true],
  [ON_THE_WAY, false],
] as const)
  void test(`a question whose price ends ${end}, from a seller that then refuses the connection, ${expected ? 'was not sent' : 'may not be called not sent'}`, async (t) => {
    const session = await endingPrice(
      t,
      false,
      [end],
      true,
      parseBuyerRoutingPolicy({
        onBusy: BUYER_BUSY_POLICIES.WAIT,
        queueWaitMs: 1000,
      }),
    );
    const { answer, dispatch } = await session.ask({}, () => {
      session.refuseConnections(true);
      return session.winner();
    });
    const view = shown(await failure(answer), dispatch);
    if (expected)
      assert.deepEqual(
        [view.code, view.neverSent],
        [PAID_EXECUTION_CODES.PEER, true],
      );
    else assert.deepEqual(view, DECLINED);
    assert.equal(session.offer.generations(), 1);
    session.refuseConnections(false);
    const next = await session.ask();
    assert.equal((await next.answer).text, 'ok!');
    await session.oneOpenChannel();
  });

void test('a question that a person stops while the buyer checks its ended price is not asked again', async (t) => {
  const session = await endingPrice(t, false, [ON_THE_WAY]);
  session.onDispatch(({ method }) => {
    if (method === BATCH_METHODS.SNAPSHOT)
      for (const turn of session.state.selections.values()) turn.stop?.();
  });
  const intent = await session.armed();
  const { answer, dispatch } = await session.ask({ intent });
  const error = await failure(answer);
  assert.ok(error instanceof DeclinedChannelRequest);
  assert.equal(await desktopOpening(process.env).armed(intent), false);
  assert.deepEqual(shown(error, dispatch), DECLINED);
  assert.equal(session.quotes(), 1);
  assert.equal(session.offer.generations(), 1);
  await session.oneOpenChannel();
});

void test('a question that a person stops as the buyer gives back its reservation is not asked again', async (t) => {
  const session = await endingPrice(t, false, [ON_THE_WAY]);
  const key = await session.key();
  const operation = key.operation();
  const { answer, dispatch } = await session.ask({
    permission: {
      ...operation,
      releaseUnsent: async () => {
        for (const turn of session.state.selections.values()) turn.stop?.();
        await operation.releaseUnsent();
      },
    },
  });
  assert.deepEqual(shown(await failure(answer), dispatch), DECLINED);
  assert.equal(session.quotes(), 1);
  assert.equal((await key.state()).reservedAtomic, '0');
  await session.oneOpenChannel();
});

for (const code of [SESSION_CODES.BUSY, PAID_EXECUTION_CODES.BUSY])
  void test(`a question from the app that a busy seller received and refused (${code}) is not called unsent or in doubt, and can be asked again with the same permission`, async (t) => {
    const session = await endingPrice(t, false, []);
    const intent = await session.armed();
    const reserve = t.mock.method(session.f.a.seller(), 'reserve', async () => {
      throw new BatchChannelError(code);
    });
    const full = await session.ask({ intent });
    const refused = await failure(full.answer);
    assert.ok(refused instanceof UnsentSellerBusyError);
    assert.deepEqual(shown(refused, full.dispatch), {
      ...DECLINED,
      code: BUYER_ROUTING_CODES.BUSY,
    });
    assert.equal(shown(refused).neverSent, true);
    assert.equal(reserve.mock.callCount(), 1);
    reserve.mock.restore();
    const { answer } = await session.ask({ intent });
    assert.equal((await answer).text, 'ok!');
    await session.oneOpenChannel();
  });

for (const [when, ends] of [
  ['on an open channel', []],
  ['after a new price', [BEFORE]],
] as const)
  void test(`a question from the app whose connection is refused once ${when} is answered with the same permission`, async (t) => {
    const session = await endingPrice(t, false, [...ends]);
    const intent = await session.armed();
    const refuseOnce = () =>
      session.breaks(FAILS_AT.CONNECTION, () => {
        throw new Error('synthetic connection refused');
      });
    if (!ends.length) {
      refuseOnce();
      const { answer } = await session.ask({ intent });
      const refused = await failure(answer);
      assert.ok(refused instanceof UnsentSellerBusyError && refused.unreached);
    }
    let prices = 0;
    const { answer } = await session.ask({ intent }, () => {
      if (++prices === 1) refuseOnce();
      return session.winner();
    });
    assert.equal((await answer).text, 'ok!');
    assert.equal(prices, ends.length && 2);
    assert.equal(session.offer.generations(), 2);
    await session.oneOpenChannel();
  });
