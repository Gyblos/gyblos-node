import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import { UnsentChannelRequestError } from '@gyblos/node/buyer-session';
import {
  BATCH_METHODS,
  BatchChannelError,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  PaymentSessionError,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';

import { BLOCK_TEXT } from './support/batch-block-product';
import {
  endingPrice,
  FAILS_AT,
  failure,
  PRICE_ENDS,
  shown,
} from './support/ending-price';

const unverified = () => {
  throw new PaymentSessionError(SESSION_CODES.UNVERIFIED);
};
const unavailable = async () => {
  throw new FreeSelectionFailure({
    ok: false,
    code: SELLER_SELECTION_CODES.NO_CANDIDATES,
  });
};
const unexpected = () => {
  throw new Error('synthetic failure');
};

for (const blocks of [false, true])
  for (const open of [false, true])
    for (const [at, fail] of [
      [FAILS_AT.CHECK, unverified],
      [FAILS_AT.PERMISSION, unexpected],
      [FAILS_AT.CONNECTION, unexpected],
    ] as const)
      void test(`a question that ends at ${at} on ${open ? 'an open' : 'a new'} channel${blocks ? ' paid in parts' : ''} was not sent, holds nothing and leaves the channel usable`, async (t) => {
        const session = await endingPrice(t, blocks, [], open);
        const key = await session.key();
        const permission = key.operation();
        session.breaks(at, fail);
        const { answer, dispatch } = await session.ask({ permission });
        const error = await failure(answer);
        assert.equal(shown(error, dispatch).neverSent, true);
        assert.equal(
          shown(error, { ...dispatch, asked: true }).neverSent,
          false,
        );
        assert.notEqual(
          shown(error, { ...dispatch, asked: true, refused: true }).code,
          PAID_EXECUTION_CODES.INTERNAL,
        );
        permission.abandon();
        assert.equal(session.offer.generations(), open ? 1 : 0);
        assert.deepEqual(await key.state(), {
          blocked: false,
          reservedAtomic: '0',
          spentAtomic: '0',
        });
        const next = await session.ask({ intent: await session.armed() });
        assert.equal((await next.answer).text, blocks ? BLOCK_TEXT : 'ok!');
        await session.oneOpenChannel();
      });

type Session = Awaited<ReturnType<typeof endingPrice>>;
const SELLER_LOST = 'loses the seller before it says that the channel is open';
const EARLY_ENDS = {
  'is stopped while the channel opens': (session: Session, stop: () => void) =>
    session.onDispatch(({ method }) => {
      if (method === BATCH_METHODS.OPEN) setImmediate(stop);
    }),
  'is stopped while the deposit is confirmed': (
    session: Session,
    stop: () => void,
  ) => session.breaks(FAILS_AT.CHECK, stop),
  [SELLER_LOST]: (session: Session) =>
    session.onDispatch(({ method }) => {
      if (method === BATCH_METHODS.PREPARE) session.refuseConnections(true);
    }),
};
const NOTHING_HELD = { blocked: false, reservedAtomic: '0', spentAtomic: '0' };

for (const blocks of [false, true])
  for (const channel of ['a new', 'an open', 'a doubted'] as const)
    for (const [what, arrange] of Object.entries(EARLY_ENDS)) {
      if (channel === 'a new' && arrange === EARLY_ENDS[SELLER_LOST]) continue;
      void test(`a question that ${what}, on ${channel} channel${blocks ? ' paid in parts' : ''}, gives the API key its amount back at once`, async (t) => {
        const session = await endingPrice(t, blocks, [], channel !== 'a new');
        if (channel === 'a doubted') {
          session.breaks(FAILS_AT.CHECK, unverified);
          await failure((await session.ask()).answer);
        }
        const key = await session.key();
        const permission = key.operation();
        const cut = new AbortController();
        arrange(session, () => cut.abort());
        const { answer, dispatch } = await session.ask({
          permission,
          signal: cut.signal,
        });
        await failure(answer);
        permission.abandon();
        assert.notEqual(dispatch.asked, true);
        assert.equal(dispatch.questionSent, undefined);
        assert.deepEqual(await key.state(), NOTHING_HELD);
      });
    }

for (const blocks of [false, true])
  void test(`only the write that carries the question${blocks ? ' paid in parts' : ''} marks it as sent`, async (t) => {
    const session = await endingPrice(t, blocks, []);
    const marks: [BatchChannelRequest['method'], boolean][] = [];
    let current: Awaited<ReturnType<Session['ask']>>['dispatch'] | undefined;
    session.onDispatch(({ method }) =>
      marks.push([method, current?.questionSent === true]),
    );
    const { answer, dispatch } = await session.ask();
    current = dispatch;
    await answer;
    const { PREPARE, OPEN, EXECUTE } = BATCH_METHODS;
    const steps = new Set<string>([PREPARE, OPEN, EXECUTE]);
    assert.deepEqual(
      marks.filter(([method]) => steps.has(method)),
      [
        [PREPARE, false],
        [OPEN, false],
        [EXECUTE, true],
      ],
    );
  });

void test('no code makes a question that did not leave the buyer look sent', async (t) => {
  const session = await endingPrice(t, false, []);
  const sent: string[] = [];
  session.onDispatch(({ method }) => {
    if (method === BATCH_METHODS.EXECUTE) sent.push(method);
  });
  for (const code of [
    ...Object.values(SESSION_CODES),
    ...Object.values(PAID_EXECUTION_CODES),
  ]) {
    session.breaks(FAILS_AT.CHECK, () => {
      throw new BatchChannelError(code);
    });
    const { answer, dispatch } = await session.ask();
    const result = await answer.then(
      () => undefined,
      (error: unknown) => error,
    );
    if (result === undefined) assert.equal(sent.pop(), BATCH_METHODS.EXECUTE);
    else assert.equal(shown(result, dispatch).neverSent, true, code);
    assert.deepEqual(sent, [], code);
  }
  assert.equal((await (await session.ask()).answer).text, 'ok!');
  await session.oneOpenChannel();
});

void test('a question whose time runs out before it is sent says that it was not sent', async (t) => {
  const session = await endingPrice(t, false, []);
  const limit = new AbortController();
  session.breaks(FAILS_AT.PERMISSION, () =>
    limit.abort(new DOMException('Request timed out', 'TimeoutError')),
  );
  const { answer, dispatch } = await session.ask({ signal: limit.signal });
  const { code, neverSent } = shown(await failure(answer), dispatch);
  assert.deepEqual([code, neverSent], [PAID_EXECUTION_CODES.TIMEOUT, true]);
  assert.equal((await (await session.ask()).answer).text, 'ok!');
  await session.oneOpenChannel();
});

void test('a question that a seller refused for its price, and whose second send fails before it leaves, is not called unsent', async (t) => {
  const session = await endingPrice(t, false, [PRICE_ENDS.ON_THE_WAY]);
  const { answer, dispatch } = await session.ask({}, () => {
    session.breaks(FAILS_AT.CHECK, unverified);
    return session.winner();
  });
  const { code, neverSent } = shown(await failure(answer), dispatch);
  assert.deepEqual([code, neverSent], [SESSION_CODES.REQUEST_DECLINED, false]);
  assert.equal(dispatch.refused, true);
  await session.oneOpenChannel();
});

void test('a question that a seller refused for its price and that is sent again no longer counts as refused', async (t) => {
  const session = await endingPrice(t, false, [PRICE_ENDS.ON_THE_WAY]);
  const { answer, dispatch } = await session.ask({}, () => {
    assert.equal(dispatch.refused, true);
    return session.winner();
  });
  assert.equal((await answer).text, 'ok!');
  assert.deepEqual([dispatch.asked, dispatch.refused], [true, undefined]);
  await session.oneOpenChannel();
});

for (const fail of [unverified, unexpected])
  void test(`a question that fails with ${fail === unverified ? 'a payment code' : 'an unknown error'} once it is leaving the buyer is never called unsent`, async (t) => {
    const session = await endingPrice(t, false, []);
    session.onDispatch(({ method }) => {
      if (method === BATCH_METHODS.EXECUTE) fail();
    });
    const { answer, dispatch } = await session.ask();
    const error = await failure(answer);
    assert.equal(error instanceof UnsentChannelRequestError, false);
    assert.notEqual(shown(error, dispatch).neverSent, true);
    assert.equal(dispatch.refused, undefined);
  });

for (const open of [false, true])
  void test(`a seller whose listing ends while ${open ? 'an open channel is checked' : 'the channel opens'} is asked again, and the question is answered on that channel`, async (t) => {
    const session = await endingPrice(t, false, [], open);
    session.breaks(FAILS_AT.CHECK, () => session.list(false));
    const { answer } = await session.ask(
      { intent: await session.armed() },
      () => {
        session.list(true);
        return session.winner();
      },
    );
    assert.equal((await answer).text, 'ok!');
    assert.equal(session.offer.generations(), open ? 2 : 1);
    await session.oneOpenChannel();
  });

void test('a seller whose listing ends and does not come back ends the question unsent, and its channel stays usable', async (t) => {
  const session = await endingPrice(t, false, []);
  session.breaks(FAILS_AT.CHECK, () => session.list(false));
  const { answer, dispatch } = await session.ask({}, unavailable);
  assert.equal(shown(await failure(answer), dispatch).neverSent, true);
  session.list(true);
  assert.equal((await (await session.ask()).answer).text, 'ok!');
  await session.oneOpenChannel();
});
