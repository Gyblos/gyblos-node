import assert from 'node:assert/strict';
import { test } from 'node:test';

import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { desktopBuyerFailure } from '@gyblos/desktop/buyer-error';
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
import { policy } from './support/desktop-stream';

for (const [kind, content] of [
  ['short', 'question'],
  ['long', 'x'.repeat(70 * 1024)],
] as const)
  void test(`a seller at its limit refuses a ${kind} question before it is sent and says when to ask again`, async (t) => {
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
