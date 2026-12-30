import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import type { ChatRequestDispatch } from '@gyblos/buyer/model-routes';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import {
  sessionTransport,
  type SessionState,
} from '@gyblos/buyer/session-manager';
import { executePaidSession } from '@gyblos/buyer/session-startup-ports';
import { desktopBuyerFailure } from '@gyblos/desktop/buyer-error';
import { NEVER_SENT_REASON, neverSentText } from '@gyblos/desktop/never-sent';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-routing';
import { createBuyerSessionManager } from '@gyblos/node/buyer-session';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  inspectBatchPool,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';
import {
  BATCH_METHODS,
  BatchChannelError,
} from '@gyblos/protocol/batch-channel';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { policy } from './support/desktop-paid-chat';
import { exhaustedPool, slowClose } from './support/exhausted-pool';
import { multisellerLoopback } from './support/multiseller-session';

const HANDLED: readonly string[] = [
  SESSION_CODES.BUSY,
  PAID_EXECUTION_CODES.BUSY,
  SESSION_CODES.UNVERIFIED,
];
const REFUSALS = [
  ...Object.values(SESSION_CODES),
  ...Object.values(PAID_EXECUTION_CODES),
].filter((code) => !HANDLED.includes(code));

const refusal = (work: Promise<unknown>) =>
  work.then(
    () => assert.fail('the question was answered'),
    (error: unknown) => error,
  );

function shown(error: unknown) {
  const view = classifyPaidError(error);
  assert.ok(view);
  const { message } = desktopBuyerFailure(
    { code: view.code, [BUYER_API.NEVER_SENT_FIELD]: view.neverSent },
    policy,
  );
  const { code, neverSent, detail, uncharged } = view;
  return { code, neverSent, detail, uncharged, message };
}

async function openChannel({
  f,
  offer,
}: Awaited<ReturnType<typeof exhaustedPool>>) {
  const [row] = await inspectBatchPool(f.paths);
  assert.equal(row?.stored?.snapshot.state, SESSION_STATES.OPEN);
  assert.deepEqual(f.a.calls, ['deposit']);
  assert.equal(offer.generations(), 1);
}

const UNAVAILABLE = {
  code: SESSION_CODES.UNAVAILABLE,
  neverSent: true,
  detail: undefined,
  uncharged: undefined,
  message: neverSentText(NEVER_SENT_REASON.NOT_PREPARED),
};

for (const code of REFUSALS)
  void test(`a seller that refuses to close the spent channel with ${code} does not choose what the buyer says`, async (t) => {
    const pool = await exhaustedPool(t, '20000');
    t.mock.method(pool.f.a.seller(), 'close', async () => {
      throw new BatchChannelError(code);
    });
    assert.deepEqual(shown(await refusal(pool.ask())), UNAVAILABLE);
    await openChannel(pool);
  });

void test('a seller that answers the close of the spent channel with another channel does not choose what the buyer says', async (t) => {
  const pool = await exhaustedPool(t, '20000');
  t.mock.method(pool.f.a.seller(), 'close', async () => ({
    channelId: pool.f.b.terms.owner,
    chargedAtomic: '0',
    refundedAtomic: '10000',
    transaction: 'syntheticConfirmedClose',
  }));
  assert.deepEqual(shown(await refusal(pool.ask())), UNAVAILABLE);
  await openChannel(pool);
});

for (const code of [SESSION_CODES.BUSY, PAID_EXECUTION_CODES.BUSY])
  void test(`a seller that is too busy to close the spent channel (${code}) makes the question wait`, async (t) => {
    const pool = await exhaustedPool(t, '20000');
    t.mock.method(pool.f.a.seller(), 'close', async () => {
      throw new BatchChannelError(code);
    });
    const error = await refusal(pool.ask());
    assert.ok(error instanceof UnsentSellerBusyError && error.waitable);
    await openChannel(pool);
  });

for (const code of [SESSION_CODES.BUSY, PAID_EXECUTION_CODES.BUSY])
  void test(`a seller without a place for the channel that replaces a closed one (${code}) makes the question wait`, async (t) => {
    const pool = await exhaustedPool(t, '20000');
    const service = pool.f.services[0]!;
    const { exchange } = service;
    t.mock.method(
      service,
      'exchange',
      async (...args: Parameters<typeof exchange>) => {
        if (args[0].method === BATCH_METHODS.PREPARE)
          throw new BatchChannelError(code);
        return exchange(...args);
      },
    );
    for (const question of [2, 3]) {
      const error = await refusal(pool.ask(question));
      assert.ok(error instanceof UnsentSellerBusyError);
      assert.equal(error.waitable, true);
    }
    assert.deepEqual(pool.f.a.calls, ['deposit', 'refund']);
    assert.equal(pool.offer.generations(), 1);
  });

void test('a seller that settled early and still holds the old channel does not make the question wait for a place', async (t) => {
  const f = await multisellerLoopback(
    '20000',
    undefined,
    undefined,
    undefined,
    '1000000',
  );
  t.after(f.close);
  let retired: string | undefined;
  const host = createBuyerSessionPool({
    ...f.options,
    policy: { ...f.options.policy, renewalBudgetAtomic: '20000' },
    retired: (channelId) => channelId === retired,
  });
  t.after(() => host.close());
  const [offer] = f.offers;
  const ask = async (index: number) =>
    host.execute(
      await offer!.quote(index),
      {
        ...offer!.input,
        messages: [{ role: 'user' as const, content: `question ${index}` }],
      },
      AbortSignal.timeout(10_000),
    );
  await ask(1);
  const [opened] = await inspectBatchPool(f.paths);
  retired = opened?.stored?.snapshot.channelId;
  assert.ok(retired);
  f.a.time(f.a.now() + 1);
  const service = f.services[0]!;
  const { exchange } = service;
  t.mock.method(
    service,
    'exchange',
    async (...args: Parameters<typeof exchange>) => {
      if (args[0].method === BATCH_METHODS.PREPARE)
        throw new BatchChannelError(SESSION_CODES.BUSY);
      return exchange(...args);
    },
  );
  for (const question of [2, 3]) {
    const error = await refusal(ask(question));
    assert.ok(error instanceof UnsentSellerBusyError, String(error));
    assert.equal(error.waitable, false);
  }
  const [row] = await inspectBatchPool(f.paths);
  assert.deepEqual(row?.stored?.retiredSellerNodeIds, [f.a.terms.sellerNodeId]);
  assert.deepEqual(f.a.calls, ['deposit']);
});

void test('a seller that cannot verify the close leaves the buyer reading the chain until the question ends', async (t) => {
  const pool = await exhaustedPool(t, '20000');
  t.mock.method(pool.f.a.seller(), 'close', async () => {
    throw new BatchChannelError(SESSION_CODES.UNVERIFIED);
  });
  const view = classifyPaidError(
    await refusal(pool.ask(2, AbortSignal.timeout(500))),
  );
  assert.equal(view?.code, PAID_EXECUTION_CODES.TIMEOUT);
  assert.equal(view?.neverSent, true);
  assert.deepEqual(pool.f.a.calls, ['deposit']);
  assert.equal(pool.offer.generations(), 1);
});

void test('the seller that a question leaves does not choose what the buyer says when it refuses to close', async (t) => {
  const f = await multisellerLoopback('20000', '20000');
  t.after(f.close);
  const inspect = () => inspectBatchSession(f.a.buyerOptions.paths);
  const buyer = createBuyerSessionManager({
    ...f.options,
    inspect,
    switchingAllowed: async () => true,
    backend: async () => ({
      inspect,
      create: async () => f.a.buyer,
      observe: f.a.sellerOptions.observe,
      renew: async () => assert.fail('unexpected renewal'),
    }),
  });
  t.after(() => buyer.close());
  const [previous, next] = [f.offers[0]!, f.offers[1]!];
  await buyer.execute(
    await previous.quote(1),
    previous.input,
    AbortSignal.timeout(3000),
  );
  t.mock.method(f.a.seller(), 'close', async () => {
    throw new BatchChannelError(SESSION_CODES.OPENING_RETURNED);
  });
  const error = await refusal(
    buyer.execute(await next.quote(2), next.input, AbortSignal.timeout(3000)),
  );
  assert.deepEqual(shown(error), UNAVAILABLE);
  assert.equal(f.a.buyer.snapshot().state, SESSION_STATES.OPEN);
  assert.equal(next.generations(), 0);
});

async function askedThroughBuyer(t: TestContext) {
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const pool = await slowClose(t, {
    ...sessionTransport(state, false),
    operationMs: 300,
  });
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const ask = async (index: number, maxAtomic?: string) => {
    const quote = await pool.offer.quote(index, maxAtomic ? { maxAtomic } : {});
    return refusal(
      executePaidSession(
        {
          unresolved: async () => false,
          preflight: async () => {},
          checkChannel: async () => {},
          execute: (...args) => pool.host().execute(...args),
        },
        state,
        { nodeId: quote.offer.nodeId, quote },
        pool.offer.input,
        AbortSignal.timeout(10_000),
        undefined,
        () => {},
        undefined,
        undefined,
        undefined,
        dispatch,
      ),
    );
  };
  return { pool, dispatch, ask };
}

void test('a question that the seller refused as busy, and that then cannot wait for the close, does not say that it was not sent', async (t) => {
  const { pool, dispatch, ask } = await askedThroughBuyer(t);
  const busy = t.mock.method(pool.f.a.seller(), 'reserve', async () => {
    throw new BatchChannelError(PAID_EXECUTION_CODES.BUSY);
  });
  assert.ok((await ask(2)) instanceof UnsentSellerBusyError);
  assert.equal(busy.mock.callCount(), 1);
  const view = classifyPaidError(await ask(3, '9980'), dispatch);
  assert.equal(view?.code, PAID_EXECUTION_CODES.TIMEOUT);
  assert.equal(view?.neverSent, false);
  assert.equal(view.uncharged, true);
  await openChannel(pool);
});

void test('a question that only met the slow close says that it was not sent', async (t) => {
  const { pool, dispatch, ask } = await askedThroughBuyer(t);
  const view = classifyPaidError(await ask(2, '9980'), dispatch);
  assert.equal(view?.code, PAID_EXECUTION_CODES.TIMEOUT);
  assert.equal(view?.neverSent, true);
  await openChannel(pool);
});
