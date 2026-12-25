import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  ClosedChannelQuoteError,
  DeclinedChannelRequest,
} from '@gyblos/node/batch-buyer';
import { inspectBatchSession } from '@gyblos/payments-upto/batch-session';
import {
  ENGINE_ERROR_CODES,
  REQUEST_OPTIONS,
} from '@gyblos/protocol/constants';
import { EngineError } from '@gyblos/protocol/engine';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { blockProduct } from './support/batch-block-product';
import type { batchOfferFixture } from './support/batch-iroh-offer';
import { closedChannelRig } from './support/closed-channel';

type Offers = Awaited<ReturnType<typeof batchOfferFixture>>;
const SEED = [REQUEST_OPTIONS.SEED];
const options = { seed: 7 };

function limits(
  t: TestContext,
  changed: { maxRequests?: number; maxChannelRequests: number },
) {
  const { maxRequests, maxChannelRequests } = BATCH_SESSION_DEFAULTS;
  Object.assign(BATCH_SESSION_DEFAULTS, changed);
  t.after(() =>
    Object.assign(BATCH_SESSION_DEFAULTS, { maxRequests, maxChannelRequests }),
  );
}
function refusesOptions(offers: Offers) {
  offers.live.offer = { ...offers.live.offer, options: SEED };
  const { engine } = offers.live;
  const generate = engine.generate.bind(engine);
  engine.generate = async (input) => {
    if (input.options) throw new EngineError(ENGINE_ERROR_CODES.REJECTED);
    return generate(input);
  };
}
const refused = (error: unknown) =>
  error instanceof DeclinedChannelRequest &&
  error.code === PAID_EXECUTION_CODES.UNSUPPORTED;

for (const blocks of [true, false])
  void test(`both sides count every refused option, and more of them than a journal keeps hold no money (blocks: ${blocks})`, async (t) => {
    const refusals = 40;
    limits(t, { maxRequests: 36, maxChannelRequests: refusals + 1 });
    const f = await blockProduct({ blocks });
    t.after(f.close);
    refusesOptions(f.offers);
    const sides = () =>
      Promise.all(
        [f.f.buyerOptions, f.f.sellerOptions].map(async ({ paths }) => {
          const stored = await inspectBatchSession(paths);
          assert.ok(stored);
          return stored;
        }),
      );
    await f.buyer.execute(await f.offers.quote(1), f.offers.input);
    const { cumulativeAtomic } = f.f.buyer.snapshot();
    for (let turn = 1; turn <= refusals; turn++) {
      for (const side of await sides()) assert.ok(!side.requestLimitReached);
      const quote = await f.offers.quote(turn + 1, { options: SEED });
      await assert.rejects(
        f.buyer.execute(quote, { ...f.offers.input, options }),
        refused,
      );
    }
    for (const { requestLimitReached, snapshot } of await sides()) {
      assert.equal(requestLimitReached, true);
      assert.equal(snapshot.reservedAtomic, '0');
      assert.equal(snapshot.cumulativeAtomic, cumulativeAtomic);
    }
  });

void test('a channel that refused options filled is closed and refunded, and the next question is quoted again', async (t) => {
  const refusals = 3;
  limits(t, { maxChannelRequests: refusals });
  const { f, buyer, ask, row } = await closedChannelRig(t, 0);
  const offers = f.offers[0]!;
  refusesOptions(offers);
  for (let index = 1; index <= refusals; index++)
    await assert.rejects(
      buyer.execute(
        await offers.quote(index, { options: SEED }),
        { ...offers.input, options },
        t.signal,
      ),
      refused,
    );
  await assert.rejects(ask(refusals + 1), ClosedChannelQuoteError);
  const closed = await row();
  assert.equal(closed?.stored?.snapshot.state, SESSION_STATES.CLOSED);
  assert.equal(closed.stored.snapshot.reservedAtomic, '0');
  assert.equal(closed.uncertain, false);
  assert.equal(closed.refundedAtomic, closed.terms.depositAtomic);
});
