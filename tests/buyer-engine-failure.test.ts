import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { busyWait } from '@gyblos/buyer/busy-wait';
import { listingRenewal } from '@gyblos/buyer/listing-renewal';
import { requotedPaidAttempt } from '@gyblos/buyer/paid-attempt';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { HTTP_STATUS } from '@gyblos/config';
import { ExpiredFundedQuoteError } from '@gyblos/node/batch-buyer';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import {
  BATCH_METHODS,
  BatchChannelError,
} from '@gyblos/protocol/batch-channel';
import { BATCH_STREAM } from '@gyblos/protocol/batch-stream';
import { ENGINE_ERROR_CODES } from '@gyblos/protocol/constants';
import { EngineError } from '@gyblos/protocol/engine';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  SESSION_CODES,
  type SessionSnapshot,
} from '@gyblos/protocol/payment-session';

import { batchPrepareFixture } from './support/batch-prepare';
import { failure } from './support/ending-price';

const PAUSES_MS = [2_000, 5_000, 15_000];
const RETRIES = PAUSES_MS.length;
const QUESTION_MS = 160_000;
const LIMITED = 'limited';
const CUT = 'cut';
const REFUSED = 'refused';
type Turn = typeof LIMITED | typeof CUT | typeof REFUSED;

interface Options {
  turns?: readonly Turn[];
  text?: string;
  snapshot?: Partial<SessionSnapshot> | 'none';
  quotes?: (asked: number, nodeId: string) => Error | undefined;
  spentMs?: number;
  quoteMs?: number;
  leftMs?: number;
  onPause?: (caller: AbortController) => void;
}

async function failingSeller(
  t: TestContext,
  {
    turns = [LIMITED],
    text,
    snapshot,
    quotes = () => undefined,
    spentMs = 0,
    quoteMs = 0,
    leftMs = Infinity,
    onPause = () => {},
  }: Options = {},
) {
  const events: string[] = [];
  const f = await batchPrepareFixture(undefined, undefined, () => async () => {
    events.push('amount freed');
  });
  t.after(f.close);
  const caller = new AbortController();
  const { signal } = caller;
  const pauses: number[] = [];
  let clock = 0;
  const renewal = listingRenewal(
    1,
    busyWait(undefined, {
      now: () => clock,
      allowance: { left: () => leftMs, spend: () => {} },
      pause: async (ms) => {
        pauses.push(ms);
        clock += ms;
        events.push('pause');
        onPause(caller);
        signal.throwIfAborted();
      },
    }),
    { rest: (nodeIds) => void events.push(`left ${[...nodeIds].join()}`) },
  );
  let signed = 0;
  const priced = async () => {
    const quote = await f.offers.quote(++signed);
    return { nodeId: quote.offer.nodeId, quote };
  };
  const { nodeId, quote: first } = await priced();
  await f.buyer.execute(first, f.offers.input);
  const paid = BigInt(f.rig.buyer.snapshot().cumulativeAtomic);

  let sent = 0;
  const answered = f.offers.live.engine.generate;
  f.offers.generate(async (input) => {
    if (turns[sent - 1] === LIMITED)
      throw new EngineError(ENGINE_ERROR_CODES.RATE_LIMITED);
    f.offers.generate(undefined);
    return answered(input);
  });
  f.intercept(async (...args) => {
    const [{ method }] = args;
    if (method === BATCH_METHODS.EXECUTE) {
      const turn = turns[sent++];
      if (text) {
        await args[3]?.(text, BATCH_STREAM.events.DELTA);
        throw new BatchChannelError(PAID_EXECUTION_CODES.ENGINE);
      }
      if (turn === REFUSED)
        throw new BatchChannelError(PAID_EXECUTION_CODES.UNSUPPORTED);
      if (turn === CUT) {
        f.dropConnection();
        throw new BatchChannelError(PAID_EXECUTION_CODES.INTERNAL);
      }
    }
    if (method === BATCH_METHODS.SNAPSHOT && snapshot === 'none')
      throw new BatchChannelError(SESSION_CODES.UNAVAILABLE);
    const result = await f.service.exchange(...args);
    return method === BATCH_METHODS.SNAPSHOT && 'snapshot' in result
      ? { snapshot: Object.assign({}, result.snapshot, snapshot) }
      : result;
  });
  let asked = 0;
  const ask = async () => {
    const winner = await priced();
    clock += spentMs;
    return requotedPaidAttempt(
      ({ quote }) =>
        f.buyer.execute(quote, f.offers.input, undefined, async () => {}),
      winner,
      async () => {
        clock += quoteMs;
        const refusal = quotes(++asked, nodeId);
        if (refusal) throw refusal;
        return priced();
      },
      undefined,
      (busy) => renewal.turn(busy, signal),
      (seller, unpriced) => renewal.engineRest(seller, signal, unpriced),
    );
  };
  return {
    f,
    ask,
    paid,
    nodeId,
    pauses,
    events,
    sent: () => sent,
    asked: () => asked,
    lastedMs: () => clock,
    held() {
      const { cumulativeAtomic, reservedAtomic } = f.rig.buyer.snapshot();
      return { charged: BigInt(cumulativeAtomic) - paid, reservedAtomic };
    },
  };
}

function engineFailed(error: unknown) {
  const view = classifyPaidError(error);
  assert.equal(view?.code, PAID_EXECUTION_CODES.ENGINE);
  assert.equal(view.status, HTTP_STATUS.serviceUnavailable);
  assert.equal(view.neverSent, false);
  return view;
}

for (const failures of [1, RETRIES])
  void test(`a question that the seller's provider refused is asked again after a pause, answered and paid once (refusals: ${failures})`, async (t) => {
    const buyer = await failingSeller(t, {
      turns: Array.from({ length: failures }, () => LIMITED),
    });
    assert.equal((await buyer.ask()).text, 'ok!');
    assert.equal(buyer.sent(), failures + 1);
    assert.deepEqual(buyer.pauses, PAUSES_MS.slice(0, failures));
    assert.deepEqual(buyer.held(), {
      charged: buyer.paid,
      reservedAtomic: '0',
    });
    assert.deepEqual(buyer.f.rig.calls, ['deposit']);
  });

void test('a question that the provider refuses every time ends with the error of the engine and holds nothing', async (t) => {
  const buyer = await failingSeller(t, {
    turns: Array.from({ length: 10 }, () => LIMITED),
  });
  assert.equal(engineFailed(await failure(buyer.ask())).uncharged, true);
  assert.equal(buyer.sent(), RETRIES + 1);
  assert.deepEqual(buyer.pauses, PAUSES_MS);
  assert.deepEqual(buyer.held(), { charged: 0n, reservedAtomic: '0' });
});

void test('the amount of an API key and the connection to the seller are free during the pause', async (t) => {
  const buyer = await failingSeller(t);
  await buyer.ask();
  assert.deepEqual(buyer.events, [
    'amount freed',
    `left ${buyer.nodeId}`,
    'pause',
  ]);
});

void test('a failure after some text was shown is not asked again', async (t) => {
  const buyer = await failingSeller(t, { text: 'ok' });
  assert.equal(engineFailed(await failure(buyer.ask())).uncharged, true);
  assert.equal(buyer.sent(), 1);
  assert.deepEqual(buyer.pauses, []);
});

for (const [claim, snapshot] of Object.entries({
  'still holds its amount': { reservedAtomic: '1' },
  'counts another total': { cumulativeAtomic: '41' },
  'does not say what the channel holds': 'none',
} satisfies Record<string, Options['snapshot']>))
  void test(`a failure is not asked again when the seller ${claim}`, async (t) => {
    const buyer = await failingSeller(t, { snapshot });
    assert.equal(engineFailed(await failure(buyer.ask())).uncharged, undefined);
    assert.equal(buyer.sent(), 1);
    assert.deepEqual(buyer.pauses, []);
    assert.notEqual(buyer.held().reservedAtomic, '0');
  });

void test('a request that the seller cannot serve is not asked again', async (t) => {
  const buyer = await failingSeller(t, { turns: [REFUSED] });
  const view = classifyPaidError(await failure(buyer.ask()));
  assert.equal(view?.code, PAID_EXECUTION_CODES.UNSUPPORTED);
  assert.equal(buyer.sent(), 1);
  assert.deepEqual(buyer.pauses, []);
});

void test('refusals of the provider and cut connections share one limit of attempts', async (t) => {
  const buyer = await failingSeller(t, {
    turns: [CUT, LIMITED, CUT, LIMITED, LIMITED],
  });
  engineFailed(await failure(buyer.ask()));
  assert.equal(buyer.sent(), RETRIES + 1);
  assert.deepEqual(buyer.pauses, PAUSES_MS.slice(0, 1));
  assert.deepEqual(buyer.held(), { charged: 0n, reservedAtomic: '0' });
});

void test('cancelling during the pause ends the question at once', async (t) => {
  const left = new Error('left');
  const buyer = await failingSeller(t, {
    turns: [LIMITED, LIMITED],
    onPause: (caller) => caller.abort(left),
  });
  assert.equal(await failure(buyer.ask()), left);
  assert.equal(buyer.sent(), 1);
  assert.deepEqual(buyer.held(), { charged: 0n, reservedAtomic: '0' });
});

for (const [claim, options] of Object.entries({
  'the time of the question': { spentMs: QUESTION_MS - PAUSES_MS[0]! },
  'the time that the request can wait': { leftMs: PAUSES_MS[0]! },
} satisfies Record<string, Options>))
  void test(`a pause that does not fit in ${claim} is not started`, async (t) => {
    const buyer = await failingSeller(t, options);
    engineFailed(await failure(buyer.ask()));
    assert.equal(buyer.sent(), 1);
    assert.deepEqual(buyer.pauses, []);
  });

void test('a seller that raised its price is not asked again without permission', async (t) => {
  const buyer = await failingSeller(t, {
    quotes: (_asked, nodeId) =>
      new UnsentSellerChoiceError(SESSION_CODES.PRICE_CHANGED, nodeId),
  });
  assert.equal(engineFailed(await failure(buyer.ask())).uncharged, true);
  assert.equal(buyer.sent(), 1);
  assert.deepEqual(buyer.pauses, PAUSES_MS.slice(0, 1));
});

void test('a seller that gives no price until its engine is back is asked again within the same pauses', async (t) => {
  const buyer = await failingSeller(t, {
    quotes: (asked) =>
      asked < RETRIES
        ? new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED)
        : undefined,
  });
  assert.equal((await buyer.ask()).text, 'ok!');
  assert.equal(buyer.sent(), 2);
  assert.deepEqual(buyer.pauses, PAUSES_MS);
});

void test('a seller that never gives a price again ends with the error of the engine', async (t) => {
  const buyer = await failingSeller(t, {
    quotes: () => new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED),
  });
  assert.equal(engineFailed(await failure(buyer.ask())).uncharged, true);
  assert.equal(buyer.sent(), 1);
  assert.deepEqual(buyer.pauses, PAUSES_MS);
});

for (const { quoteMs, pauses, lastedMs } of [
  { quoteMs: 1_000, pauses: [2_000, 4_000, 14_000], lastedMs: 23_000 },
  { quoteMs: 10_000, pauses: [2_000, 10_000], lastedMs: 32_000 },
  { quoteMs: 21_000, pauses: [2_000, 0], lastedMs: 44_000 },
])
  void test(`the time that a seller takes to give no price counts as part of the pauses (${quoteMs} ms)`, async (t) => {
    const buyer = await failingSeller(t, {
      quoteMs,
      quotes: () => new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED),
    });
    assert.equal(engineFailed(await failure(buyer.ask())).uncharged, true);
    assert.equal(buyer.sent(), 1);
    assert.deepEqual(buyer.pauses, pauses);
    assert.equal(buyer.asked(), pauses.length);
    assert.equal(buyer.lastedMs(), lastedMs);
  });

void test('the time that a price took does not shorten the pause after the provider refuses again', async (t) => {
  const buyer = await failingSeller(t, {
    turns: [LIMITED, LIMITED],
    quoteMs: 4_000,
  });
  assert.equal((await buyer.ask()).text, 'ok!');
  assert.deepEqual(buyer.pauses, PAUSES_MS.slice(0, 2));
});
