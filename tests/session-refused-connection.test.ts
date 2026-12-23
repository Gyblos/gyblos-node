import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { chatErrorReason } from '@gyblos/buyer/chat-error-reason';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import {
  blockTestMeter,
  configureBlockEngine,
} from './support/batch-block-product';
import { multisellerLoopback } from './support/multiseller-session';

const STEPS = { PREPARE: 1, OPEN: 2, EXECUTE: 3, APPROVE: 4 } as const;
const PRICE = 40;

async function refusingSeller(t: TestContext, blocks = false) {
  const f = await multisellerLoopback(
    null,
    undefined,
    undefined,
    undefined,
    undefined,
    blocks,
  );
  if (blocks) for (const each of f.offers) configureBlockEngine(each);
  let refuseAt = 0;
  let live: { close(code: bigint, reason: number[]): void } | undefined;
  const refused = () => {
    refuseAt = 0;
    live?.close(0n, []);
    return new Error('synthetic connection refused');
  };
  const buyer = createBuyerSessionPool({
    ...f.options,
    ...(blocks && { meter: blockTestMeter }),
    endpoint: {
      ...f.options.endpoint,
      async connect(...args) {
        if (refuseAt === 1) throw refused();
        const connection = await f.options.endpoint.connect(...args);
        live = connection;
        return {
          ...connection,
          async openBi() {
            if (refuseAt > 0 && --refuseAt === 0) throw refused();
            return connection.openBi();
          },
        };
      },
    },
  });
  t.after(async () => {
    await buyer.close();
    await f.close();
  });
  const offer = f.offers[0]!;
  const ask = async (index: number, onDelta?: () => Promise<void>) =>
    buyer.execute(await offer.quote(index), offer.input, t.signal, onDelta);
  const spent = async () =>
    (await f.options.inspect())[0]?.stored?.snapshot.cumulativeAtomic;
  return {
    f,
    offer,
    ask,
    spent,
    refuse: (step: number) => {
      refuseAt = step;
    },
    cut: async () => live?.close(0n, []),
  };
}

const neverReached = (error: unknown) => {
  const view = classifyPaidError(error);
  assert.deepEqual(
    [view?.code, view?.neverSent],
    [PAID_EXECUTION_CODES.PEER, true],
  );
  assert.match(
    view?.detail ?? chatErrorReason(view!.code) ?? '',
    /could not be reached/,
  );
  return true;
};

void test('a seller that refuses the connection of a new buyer was not reached, and no deposit is signed', async (t) => {
  const { f, offer, ask, spent, refuse } = await refusingSeller(t);
  refuse(STEPS.PREPARE);
  await assert.rejects(ask(1), neverReached);
  assert.deepEqual(f.a.calls, []);
  assert.equal(offer.generations(), 0);
  await ask(2);
  assert.equal(await spent(), String(PRICE));
});

for (const blocks of [false, true])
  for (const step of ['PREPARE', 'OPEN', 'EXECUTE'] as const)
    void test(`a connection refused at ${step} of a later question${blocks ? ' paid in parts' : ''} says that it was not sent, and the same question is answered next`, async (t) => {
      const { offer, ask, spent, refuse } = await refusingSeller(t, blocks);
      await ask(1);
      const before = await spent();
      refuse(STEPS[step]);
      await assert.rejects(ask(2), neverReached);
      assert.equal(offer.generations(), 1);
      assert.equal(await spent(), before);
      await ask(3);
      assert.equal(offer.generations(), 2);
      assert.equal(Number(await spent()), 2 * Number(before));
    });

void test('a connection refused for the signature delivers the answer once and charges it once', async (t) => {
  const { offer, ask, spent, refuse } = await refusingSeller(t);
  await ask(1);
  refuse(STEPS.APPROVE);
  assert.ok((await ask(2)).value.text);
  assert.equal(offer.generations(), 2);
  await ask(3);
  assert.equal(offer.generations(), 3);
  assert.equal(await spent(), String(3 * PRICE));
});

void test('a connection that ends in the middle of an answer paid in parts may have been sent', async (t) => {
  const { offer, ask, cut } = await refusingSeller(t, true);
  await ask(1);
  await assert.rejects(ask(2, cut), (error: unknown) => {
    assert.equal(classifyPaidError(error)?.neverSent, false);
    return true;
  });
  assert.equal(offer.generations(), 2);
});
