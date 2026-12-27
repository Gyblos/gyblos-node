import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BUYER_SELECTION_CODES } from '@gyblos/buyer/constants';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { refusals } from '@gyblos/buyer/session-retirement';
import { noCandidateLeft } from '@gyblos/buyer/session-routing';
import { desktopBuyerFailure } from '@gyblos/desktop/buyer-error';
import { UnopenedQuoteError } from '@gyblos/node/batch-buyer';
import { createBuyerRouter } from '@gyblos/node/buyer-routing';
import { UnsentPausedSellerError } from '@gyblos/node/buyer-session';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';
import {
  BATCH_METHODS,
  BatchChannelError,
} from '@gyblos/protocol/batch-channel';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  blockProduct,
  configureBlockEngine,
} from './support/batch-block-product';
import { batchQuote } from './support/batch-quote';
import { policy } from './support/desktop-stream';
import { none, POOL, prices } from './support/session-retirement';

async function askSellers(
  sellers: string[],
  failure: UnsentPausedSellerError | UnopenedQuoteError,
) {
  const { quote } = await batchQuote();
  const router = createBuyerRouter({
    policy: POOL.routing,
    priceCeilings: prices,
    unresolved: async () => false,
    reference: async () => quote.offer.prices,
    noCandidates: noCandidateLeft,
  });
  const long = refusals({}, POOL, async () => [], none);
  const ports = long.route<string>({
    free: async () => assert.fail('free route'),
    select: async (excluded) => {
      const nodeId = sellers.find((id) => !excluded.has(id));
      if (!nodeId)
        throw new FreeSelectionFailure({
          ok: false,
          code: BUYER_SELECTION_CODES.NO_OFFER,
        });
      return { nodeId, quote };
    },
    takeRefusal: long.takeRefusal,
    paid: ({ nodeId }) =>
      long.paid(nodeId, async () => {
        if (nodeId === failure.nodeId) throw failure;
        return nodeId;
      }),
  });
  try {
    return await router.execute(ports, AbortSignal.timeout(3000)).then(
      ({ result }) => result,
      long.fail((error) => error),
    );
  } finally {
    await router.close();
  }
}

void test('a seller whose quotes keep expiring before a channel opens is passed over, and is named when it is the only one', async () => {
  const failure = new UnopenedQuoteError('seller-a');
  assert.equal(await askSellers(['seller-a', 'seller-b'], failure), 'seller-b');
  await assert.rejects(
    askSellers(['seller-a'], failure),
    (error) => error === failure,
  );
});

for (const [kind, content] of [
  ['short', 'question'],
  ['long', 'x'.repeat(70 * 1024)],
] as const)
  void test(`a seller at its limit refuses a ${kind} question before it is sent, and the next seller takes it`, async (t) => {
    const f = await blockProduct();
    t.after(f.close);
    configureBlockEngine(f.offers);
    await f.buyer.execute(await f.offers.quote(1), f.offers.input);
    const { exchange } = f.service;
    let executed = 0;
    let paused = true;
    t.mock.method(
      f.service,
      'exchange',
      async (...args: Parameters<typeof exchange>) => {
        if (paused && args[0].method === BATCH_METHODS.PREPARE)
          throw new BatchChannelError(PAID_EXECUTION_CODES.BUDGET_EXHAUSTED);
        if (args[0].method === BATCH_METHODS.EXECUTE) executed++;
        return exchange.apply(f.service, args);
      },
    );
    const quote = await f.offers.quote(2);
    const input = {
      ...f.offers.input,
      messages: [{ role: FREE_CHAT_ROLES.USER, content }],
    };
    const failure: unknown = await f.buyer
      .execute(quote, input, AbortSignal.timeout(3000))
      .then(
        () => assert.fail('the seller refused'),
        (error: unknown) => error,
      );
    const view = classifyPaidError(failure);
    assert.equal(view?.code, PAID_BUYER_CODES.SELLER_PAUSED);
    assert.equal(view?.neverSent, true);
    assert.match(String(view?.detail), /within an hour/u);
    assert.doesNotMatch(String(view?.detail), /unpaid|cut|limit/iu);
    assert.match(
      desktopBuyerFailure(
        { code: view?.code, [BUYER_API.NEVER_SENT_FIELD]: true },
        policy,
      ).message,
      /within an hour/u,
    );
    assert.ok(failure instanceof UnsentPausedSellerError);
    assert.equal(failure.nodeId, quote.offer.nodeId);
    assert.equal(executed, 0);
    assert.equal(await askSellers([failure.nodeId, 'next'], failure), 'next');
    await assert.rejects(
      askSellers([failure.nodeId], failure),
      (error) => error === failure,
    );
    paused = false;
    await f.buyer.execute(await f.offers.quote(3), f.offers.input);
    assert.equal(executed, 1);
  });

void test('a seller that refuses the channel terms is not described as paused', async (t) => {
  const f = await blockProduct();
  t.after(f.close);
  configureBlockEngine(f.offers);
  await f.buyer.execute(await f.offers.quote(1), f.offers.input);
  t.mock.method(f.service, 'exchange', async () => {
    throw new BatchChannelError(SESSION_CODES.LIMIT);
  });
  await assert.rejects(
    f.buyer.execute(await f.offers.quote(2), f.offers.input),
    (error: unknown) =>
      classifyPaidError(error)?.code !== PAID_BUYER_CODES.SELLER_PAUSED,
  );
});
