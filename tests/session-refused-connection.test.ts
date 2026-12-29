import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { chatErrorReason } from '@gyblos/buyer/chat-error-reason';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  OPENING_STATUS,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';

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
    '1000000',
    blocks,
  );
  Object.assign(f.a.buyerOptions, {
    openingStatus: async () => OPENING_STATUS.PRESENT,
  });
  if (blocks) for (const each of f.offers) configureBlockEngine(each);
  let refuseAt = 0;
  let away = false;
  let stays = false;
  let live: { close(code: bigint, reason: number[]): void } | undefined;
  const refused = () => {
    refuseAt = 0;
    away = stays;
    live?.close(0n, []);
    return new Error('synthetic connection refused');
  };
  const buyer = createBuyerSessionPool({
    ...f.options,
    policy: {
      ...f.options.policy,
      renewalBudgetAtomic: '20000',
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    },
    ...(blocks && { meter: blockTestMeter }),
    endpoint: {
      ...f.options.endpoint,
      async connect(...args) {
        if (away || refuseAt === 1) throw refused();
        const connection = await f.options.endpoint.connect(...args);
        live = connection;
        return {
          ...connection,
          async openBi() {
            if (away || (refuseAt > 0 && --refuseAt === 0)) throw refused();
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
  const askBeyondDeposit = async (index: number) =>
    buyer.execute(
      await offer.quote(index, { maxAtomic: '9980' }),
      offer.input,
      t.signal,
    );
  const prepare = async (index: number) =>
    buyer.prepare(await offer.quote(index), t.signal);
  const spent = async () =>
    (await f.options.inspect())[0]?.stored?.snapshot.cumulativeAtomic;
  return {
    f,
    buyer,
    offer,
    ask,
    askBeyondDeposit,
    prepare,
    spent,
    refuse: (step: number, forGood = false) => {
      refuseAt = step;
      stays = forGood;
    },
    comeBack: () => {
      away = stays = false;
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
  for (const step of ['OPEN', 'EXECUTE'] as const)
    void test(`a connection refused at ${step} of a later question${blocks ? ' paid in parts' : ''} twice says that it was not sent, and the same question is answered next`, async (t) => {
      const { offer, ask, spent, refuse } = await refusingSeller(t, blocks);
      await ask(1);
      const before = await spent();
      for (const again of [2, 3]) {
        refuse(STEPS[step]);
        await assert.rejects(ask(again), neverReached);
        assert.equal(offer.generations(), 1);
        assert.equal(await spent(), before);
      }
      await ask(4);
      assert.equal(offer.generations(), 2);
      assert.equal(Number(await spent()), 2 * Number(before));
    });

for (const blocks of [false, true])
  void test(`a connection refused once at PREPARE of a later question${blocks ? ' paid in parts' : ''} is opened again, and the question is answered and charged once`, async (t) => {
    const { f, offer, ask, spent, refuse } = await refusingSeller(t, blocks);
    await ask(1);
    const before = Number(await spent());
    refuse(STEPS.PREPARE);
    await ask(2);
    assert.equal(offer.generations(), 2);
    assert.equal(Number(await spent()), 2 * before);
    assert.deepEqual(f.a.calls, ['deposit']);
  });

for (const blocks of [false, true])
  for (const step of ['PREPARE', 'OPEN', 'EXECUTE'] as const)
    void test(`a seller that refuses the connection at ${step} of a later question${blocks ? ' paid in parts' : ''} and stays away leaves no payment in doubt`, async (t) => {
      const seller = await refusingSeller(t, blocks);
      const { f, buyer, offer, ask, refuse } = seller;
      await ask(1);
      refuse(STEPS[step], true);
      for (const again of [2, 3]) {
        await assert.rejects(ask(again), neverReached);
        const [row] = await f.options.inspect();
        assert.deepEqual(
          [
            row?.requestId,
            row?.uncertain,
            row?.stored?.snapshot.reservedAtomic,
          ],
          [null, false, '0'],
        );
        assert.equal(await buyer.unresolved(offer.base.nodeId), false);
      }
      seller.comeBack();
      await ask(4);
      assert.equal(offer.generations(), 2);
      assert.deepEqual(f.a.calls, ['deposit']);
    });

for (const blocks of [false, true])
  void test(`a channel${blocks ? ' paid in parts' : ''} whose seller refused a question and stays away can still be closed`, async (t) => {
    const { f, buyer, offer, ask, refuse } = await refusingSeller(t, blocks);
    await ask(1);
    refuse(STEPS.EXECUTE, true);
    await assert.rejects(ask(2), neverReached);
    const [channel] = await f.options.inspect();
    assert.equal(
      (await buyer.closeChannel(offer.base.nodeId, t.signal))?.channelId,
      channel?.stored?.snapshot.channelId,
    );
  });

void test('a connection refused at OPEN of the first question on a channel opened ahead says that it was not sent', async (t) => {
  const { f, offer, ask, prepare, spent, refuse } = await refusingSeller(t);
  assert.equal(await prepare(1), true);
  for (const again of [2, 3]) {
    refuse(STEPS.OPEN);
    await assert.rejects(ask(again), neverReached);
    assert.equal(offer.generations(), 0);
  }
  await ask(4);
  assert.equal(await spent(), String(PRICE));
  assert.deepEqual(f.a.calls, ['deposit']);
});

void test('a connection refused after the deposit landed keeps the question at that seller, and says that its deposit is pending', async (t) => {
  const { f, offer, ask, refuse } = await refusingSeller(t);
  const seller = f.a.seller();
  const open = seller.open.bind(seller);
  t.mock.method(
    seller,
    'open',
    async (...args: Parameters<typeof open>) => {
      await open(...args);
      refuse(1);
      throw new BatchChannelError(SESSION_CODES.UNAVAILABLE);
    },
    { times: 1 },
  );
  await assert.rejects(ask(1), { code: SESSION_CODES.OPENING_PENDING });
  assert.deepEqual([f.a.calls, offer.generations()], [['deposit'], 0]);
  await ask(2);
  assert.deepEqual([f.a.calls, offer.generations()], [['deposit'], 1]);
});

void test('a connection refused for the close of a spent channel says that the question was not sent, and opens nothing', async (t) => {
  const { f, offer, ask, askBeyondDeposit, refuse } = await refusingSeller(t);
  await ask(1);
  refuse(1);
  await assert.rejects(askBeyondDeposit(2), neverReached);
  assert.equal(offer.generations(), 1);
  assert.deepEqual(f.a.calls, ['deposit']);
});

void test('a connection refused after the seller had received the question and was busy does not say that it was not sent', async (t) => {
  const { ask, refuse } = await refusingSeller(t);
  await ask(1);
  refuse(STEPS.EXECUTE);
  await assert.rejects(ask(2), (error: unknown) => {
    const view = classifyPaidError(error, {
      paid: true,
      dispatched: true,
      asked: true,
      refused: true,
    });
    assert.deepEqual(
      [view?.code, view?.neverSent, view?.uncharged],
      [PAID_EXECUTION_CODES.PEER, false, true],
    );
    return true;
  });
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
