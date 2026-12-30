import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { BUYER_IDLE_CLOSES } from '@gyblos/config/batch-session';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { BATCH_METHODS, batchFail } from '@gyblos/protocol/batch-channel';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { chosenSellerRuntime } from './support/chosen-seller-runtime';
import { idleMarket, switchingMarket } from './support/idle-market';

type Market = Awaited<ReturnType<typeof switchingMarket>>;

async function keyOperation(t: TestContext, { f }: Market) {
  const { network, mint, buyer } = f.a.terms;
  let stored: string | undefined;
  const keys = await createBuyerApiKeys({
    scope: { network, mint, payer: buyer },
    files: {
      read: async () => stored,
      write: async (value) => void (stored = value),
    },
  });
  t.after(() => keys.close());
  const { id } = await keys.create('Synthetic tool', '5000');
  return () => keys.operation(id);
}

for (const { byKey, chosen, pinned } of [
  { byKey: true, chosen: true, pinned: false },
  { byKey: true, chosen: false, pinned: true },
  { byKey: true, chosen: false, pinned: false },
  { byKey: false, chosen: false, pinned: false },
]) {
  const limited = byKey && !chosen && !pinned;
  const from = byKey ? 'an API key' : 'the person';
  const seller = chosen ? 'a chosen' : pinned ? 'a pinned' : 'no chosen';
  void test(`the eleventh switch of ${from} with ${seller} seller ${limited ? 'closes nothing' : 'works and is not counted'}`, async (t) => {
    const rig = await switchingMarket(t);
    const operation = await keyOperation(t, rig);
    let own: boolean | undefined;
    const ask = await chosenSellerRuntime(
      t,
      async (name, _sending, asked) => {
        own = asked?.limited;
        return name;
      },
      pinned,
    );
    await ask('switch', chosen, byKey ? operation() : undefined);
    assert.equal(own, limited);
    const buyer = createBuyerSessionPool(rig.f.options);
    t.after(buyer.close);
    const asking = rig.asking(buyer);
    const turn = (index: number, limit: boolean) =>
      asking(rig.f.offers[index]!, index * 10 + 1, async () => {}, limit);
    const { maxCloses } = BUYER_IDLE_CLOSES;
    for (let index = 0; index <= maxCloses; index++) await turn(index, limited);
    const eleventh = maxCloses + 1;
    if (limited) {
      await assert.rejects(turn(eleventh, limited));
      assert.equal(rig.sent('refund'), maxCloses);
      return;
    }
    await turn(eleventh, limited);
    await turn(eleventh + 1, true);
    assert.equal(rig.sent('refund'), eleventh + 1);
  });
}

for (const [moment, counted] of [
  ['a seller stays busy', false],
  ['the seller has the request', true],
] as const)
  void test(`closes cancelled while ${moment} ${counted ? 'use' : 'do not use'} the limit of the API keys`, async (t) => {
    const rig = await idleMarket(t, 1);
    const { f, third, questions } = rig;
    let cancelling = false;
    const service = f.services[0]!;
    const exchange = service.exchange.bind(service);
    let tried = () => {};
    let closes = 0;
    t.mock.method(
      service,
      'exchange',
      async (...args: Parameters<typeof exchange>) => {
        if (!cancelling || args[0].method !== BATCH_METHODS.CLOSE)
          return exchange(...args);
        closes++;
        setTimeout(tried, 100);
        if (counted) await delay(600);
        return batchFail(SESSION_CODES.BUSY);
      },
    );
    const buyer = createBuyerSessionPool(f.options);
    t.after(buyer.close);
    const ask = rig.asking(buyer);
    await ask(rig.idle, 1);
    cancelling = true;
    for (let index = 0; index < BUYER_IDLE_CLOSES.maxCloses; index++) {
      const quote = await third.quote(20 + index);
      const stop = new AbortController();
      const ended = stop.signal;
      tried = () => stop.abort();
      questions.set(quote.offer.requestId, { ended, limited: true });
      await assert.rejects(buyer.execute(quote, third.input, ended));
      await delay(600);
    }
    assert.equal(closes, BUYER_IDLE_CLOSES.maxCloses);
    cancelling = false;
    const next = ask(third, 60, async () => {}, true);
    if (counted) await assert.rejects(next, InsufficientWalletBalanceError);
    else assert.equal((await next).value.text, 'ok!');
    assert.equal(rig.sent('refund'), counted ? 0 : 1);
  });
