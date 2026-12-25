import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { requotedPaidAttempt } from '@gyblos/buyer/paid-attempt';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { ExpiredFundedQuoteError } from '@gyblos/node/batch-buyer';
import {
  BATCH_METHODS,
  BatchChannelError,
} from '@gyblos/protocol/batch-channel';
import { BATCH_STREAM } from '@gyblos/protocol/batch-stream';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import type { SessionSnapshot } from '@gyblos/protocol/payment-session';

import { batchPrepareFixture } from './support/batch-prepare';
import { failure } from './support/ending-price';

const PROOF_LIMIT_MS = 4_500;
const RETRIES = 3;

async function cutQuestions(
  t: TestContext,
  {
    cuts = 1,
    text,
    snapshot,
    requoteFailure,
  }: {
    cuts?: number;
    requoteFailure?: Error;
    text?: string;
    snapshot?: Partial<SessionSnapshot> | 'none';
  } = {},
) {
  const f = await batchPrepareFixture();
  t.after(f.close);
  let quotes = 0;
  const winner = async () => {
    const quote = await f.offers.quote(++quotes);
    return { nodeId: quote.offer.nodeId, quote };
  };
  const { quote: first } = await winner();
  await f.buyer.execute(first, f.offers.input);
  const paid = f.rig.buyer.snapshot().cumulativeAtomic;
  let sent = 0;
  f.intercept(async (...args) => {
    const [{ method }] = args;
    if (method === BATCH_METHODS.EXECUTE && ++sent <= cuts) {
      if (text) await args[3]?.(text, BATCH_STREAM.events.DELTA);
      f.dropConnection();
      throw new BatchChannelError(PAID_EXECUTION_CODES.INTERNAL);
    }
    if (method === BATCH_METHODS.SNAPSHOT && snapshot === 'none') {
      f.dropConnection();
      throw new BatchChannelError(PAID_EXECUTION_CODES.INTERNAL);
    }
    const result = await f.service.exchange(...args);
    return method === BATCH_METHODS.SNAPSHOT && 'snapshot' in result
      ? { snapshot: Object.assign({}, result.snapshot, snapshot) }
      : result;
  });
  const ask = async () =>
    requotedPaidAttempt(
      ({ quote }) =>
        f.buyer.execute(quote, f.offers.input, undefined, async () => {}),
      await winner(),
      async () => {
        if (requoteFailure) throw requoteFailure;
        return winner();
      },
    );
  return { f, ask, paid: BigInt(paid), sent: () => sent };
}

for (const cuts of [1, RETRIES])
  void test(`a question whose connection is cut before the seller reads it is answered and paid once (cuts: ${cuts})`, async (t) => {
    const { f, ask, paid, sent } = await cutQuestions(t, { cuts });
    const answer = await ask();
    assert.equal(answer.text, 'ok!');
    assert.equal(sent(), cuts + 1);
    assert.equal(f.offers.generations(), 2);
    const { cumulativeAtomic, reservedAtomic } = f.rig.buyer.snapshot();
    assert.equal(BigInt(cumulativeAtomic), paid * 2n);
    assert.equal(reservedAtomic, '0');
    assert.deepEqual(f.rig.calls, ['deposit']);
  });

void test('a question that is cut every time ends with the error of the cut and holds nothing', async (t) => {
  const { f, ask, paid, sent } = await cutQuestions(t, { cuts: 100 });
  const view = classifyPaidError(await failure(ask()));
  assert.equal(view?.code, PAID_EXECUTION_CODES.INTERNAL);
  assert.equal(view.neverSent, false);
  assert.equal(view.uncharged, true);
  assert.equal(sent(), RETRIES + 1);
  assert.equal(f.offers.generations(), 1);
  const { cumulativeAtomic, reservedAtomic } = f.rig.buyer.snapshot();
  assert.equal(BigInt(cumulativeAtomic), paid);
  assert.equal(reservedAtomic, '0');
});

void test('a question that was cut and then found no new price says that nothing was charged', async (t) => {
  const { f, ask, sent } = await cutQuestions(t, {
    requoteFailure: new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED),
  });
  const view = classifyPaidError(await failure(ask()));
  assert.equal(view?.code, PAID_EXECUTION_CODES.INTERNAL);
  assert.equal(view.neverSent, false);
  assert.equal(view.uncharged, true);
  assert.equal(sent(), 1);
  assert.equal(f.rig.buyer.snapshot().reservedAtomic, '0');
});

for (const [claim, value] of Object.entries({
  'after some text was shown': { text: 'ok' },
  'while the seller still holds its amount': {
    snapshot: { reservedAtomic: '1' },
  },
  'and the seller counts another total': {
    snapshot: { cumulativeAtomic: '41' },
  },
  'and the seller does not say what the channel holds': { snapshot: 'none' },
} satisfies Record<string, Parameters<typeof cutQuestions>[1]>))
  void test(`a question cut ${claim} is not sent again`, async (t) => {
    const { f, ask, sent } = await cutQuestions(t, value);
    const started = performance.now();
    const view = classifyPaidError(await failure(ask()));
    assert.ok(performance.now() - started < PROOF_LIMIT_MS);
    assert.equal(view?.code, PAID_EXECUTION_CODES.INTERNAL);
    assert.equal(view.neverSent, false);
    assert.equal(view.uncharged, undefined);
    assert.equal(sent(), 1);
    assert.equal(f.offers.generations(), 1);
    assert.notEqual(f.rig.buyer.snapshot().reservedAtomic, '0');
  });
