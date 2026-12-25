import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { closedChannelRig } from './support/closed-channel';
import { latch } from './support/desktop-stream';

const { ASK, CONTINUE, STOP } = CHANNEL_WHEN_EXHAUSTED;
type Rig = Awaited<ReturnType<typeof closedChannelRig>>;

const sellerCloses = async ({ f, buyer }: Rig, t: TestContext) => {
  await f.a.seller().close();
  await buyer.reconcileNow(f.a.terms.sellerNodeId, t.signal);
};
const OWNER_CLOSES = {
  'one channel': ({ f, buyer }: Rig, t: TestContext) =>
    buyer.closeChannel(f.a.terms.sellerNodeId, t.signal),
  'every channel': ({ buyer }: Rig, t: TestContext) => buyer.settle(t.signal),
};

void test('an API key may replace a channel that its seller closed by itself', async (t) => {
  const rig = await closedChannelRig(t, 1);
  await sellerCloses(rig, t);
  assert.equal(
    (await rig.row())?.stored?.snapshot.state,
    SESSION_STATES.CLOSED,
  );
  assert.equal(await rig.eligible(CONTINUE), null);
  assert.equal(await rig.eligible(ASK), SESSION_CODES.REPLACEMENT_REQUIRED);
  assert.equal(await rig.eligible(STOP), SESSION_CODES.CLOSED);
});

void test('an API key may replace a channel whose time ended', async (t) => {
  const rig = await closedChannelRig(t, 1);
  rig.f.a.time(rig.f.a.terms.expiresAt);
  assert.equal(await rig.eligible(CONTINUE), null);
  assert.equal(await rig.eligible(ASK), SESSION_CODES.REPLACEMENT_REQUIRED);
  assert.equal(await rig.eligible(STOP), SESSION_CODES.EXPIRED);
});

for (const [name, close] of Object.entries(OWNER_CLOSES)) {
  void test(`an API key waits for the owner after the owner closed ${name}`, async (t) => {
    const rig = await closedChannelRig(t, 1);
    await close(rig, t);
    assert.equal(
      (await rig.row())?.stored?.snapshot.state,
      SESSION_STATES.CLOSED,
    );
    assert.equal(await rig.eligible(CONTINUE), SESSION_CODES.CLOSED);
    assert.equal(await rig.eligible(CONTINUE, true), null);
  });

  void test(`an API key waits for the owner when the seller finishes the close of ${name} later`, async (t) => {
    const rig = await closedChannelRig(t, 1);
    const seller = rig.f.a.seller();
    const refusal = t.mock.method(seller, 'close', async () => {
      throw new Error('synthetic seller that stops');
    });
    await close(rig, t);
    refusal.mock.restore();
    await rig.buyer.close();
    await seller.close();
    const buyer = createBuyerSessionPool(rig.f.options);
    t.after(buyer.close);
    await buyer.reconcileNow(rig.f.a.terms.sellerNodeId, t.signal);
    assert.equal(
      (await rig.row())?.stored?.snapshot.state,
      SESSION_STATES.CLOSED,
    );
    assert.equal(await rig.eligible(CONTINUE), SESSION_CODES.CLOSED);
  });

  void test(`a question after a failed close of ${name} ends the wait of the API key`, async (t) => {
    const rig = await closedChannelRig(t, 1);
    const refusal = t.mock.method(rig.f.a.seller(), 'close', async () => {
      throw new Error('synthetic seller that stops');
    });
    await close(rig, t);
    refusal.mock.restore();
    await rig.ask(2);
    await sellerCloses(rig, t);
    assert.equal(await rig.eligible(CONTINUE), null);
  });
}

for (const [name, close] of Object.entries(OWNER_CLOSES))
  void test(`an API key waits for the owner who closes ${name} after a recharge, and the refund has the recharge`, async (t) => {
    const rig = await closedChannelRig(t, 1);
    const seller = rig.f.a.seller();
    rig.f.a.recharge(700n);
    const refusal = t.mock.method(seller, 'close', async () => {
      throw new Error('synthetic seller that stops');
    });
    await close(rig, t);
    assert.equal((await rig.row())?.stored?.closedByOwner, true);
    refusal.mock.restore();
    await close(rig, t);
    const stored = (await rig.row())?.stored;
    assert.equal(stored?.snapshot.state, SESSION_STATES.CLOSED);
    assert.equal(
      BigInt(stored.settlementRefundAtomic ?? '0') +
        BigInt(stored.snapshot.cumulativeAtomic),
      BigInt(rig.f.a.terms.depositAtomic) + 700n,
    );
    assert.equal(await rig.eligible(CONTINUE), SESSION_CODES.CLOSED);
    assert.equal(await rig.eligible(CONTINUE, true), null);
  });

for (const [name, close] of Object.entries(OWNER_CLOSES))
  void test(`an API key waits for the owner who closes ${name} while the buyer settles a cut answer`, async (t) => {
    const rig = await closedChannelRig(t, 1, true);
    const seller = rig.f.a.seller();
    const accept = t.mock.method(seller, 'acceptBlock', async () => {
      throw new Error('synthetic seller that stops');
    });
    await assert.rejects(rig.ask(2));
    accept.mock.restore();
    const closeNow = seller.close.bind(seller);
    const asked = latch();
    const owned = latch();
    t.mock.method(seller, 'close', async () => {
      asked.resolve();
      await owned.promise;
      return closeNow();
    });
    const settling = rig.buyer.unresolved(rig.f.a.terms.sellerNodeId);
    await asked.promise;
    const closing = close(rig, t);
    await delay(200);
    owned.resolve();
    await Promise.all([closing, settling]);
    assert.equal(
      (await rig.row())?.stored?.snapshot.state,
      SESSION_STATES.CLOSED,
    );
    assert.equal(await rig.eligible(CONTINUE), SESSION_CODES.CLOSED);
    assert.equal(await rig.eligible(CONTINUE, true), null);
  });

for (const code of [SESSION_CODES.CLOSED, SESSION_CODES.LIMIT])
  void test(`an API key waits for the owner when the close that the owner asked for ends while the seller refuses a question (${code})`, async (t) => {
    const rig = await closedChannelRig(t, 1);
    const seller = rig.f.a.seller();
    const close = seller.close.bind(seller);
    const unanswered = t.mock.method(seller, 'close', async () => {
      throw new Error('synthetic close without an answer');
    });
    await rig.buyer.closeChannel(rig.f.a.terms.sellerNodeId, t.signal);
    unanswered.mock.restore();
    t.mock.method(seller, 'reserve', async () => {
      await close();
      throw new BatchChannelError(code);
    });
    await assert.rejects(rig.ask(2), {
      code: SESSION_CODES.REQUEST_DECLINED,
    });
    assert.equal(
      (await rig.row())?.stored?.snapshot.state,
      SESSION_STATES.CLOSED,
    );
    assert.equal(await rig.eligible(CONTINUE), SESSION_CODES.CLOSED);
    assert.equal(await rig.eligible(CONTINUE, true), null);
  });

for (const later of [false, true])
  void test(`an API key waits for the owner when an answer from before the close is confirmed ${later ? 'after it' : 'during it'}`, async (t) => {
    const rig = await closedChannelRig(t, 1);
    const seller = rig.f.a.seller();
    const stopped = async () => {
      throw new Error('synthetic seller that stops');
    };
    const accept = t.mock.method(seller, 'accept', stopped);
    await rig.ask(2);
    const close = later && t.mock.method(seller, 'close', stopped);
    if (!close) accept.mock.restore();
    await rig.buyer.settle(t.signal).catch(() => undefined);
    if (close) {
      accept.mock.restore();
      close.mock.restore();
      const { sellerNodeId } = rig.f.a.terms;
      assert.equal(await rig.buyer.unresolved(sellerNodeId), false);
      await sellerCloses(rig, t);
    }
    assert.equal(
      (await rig.row())?.stored?.snapshot.state,
      SESSION_STATES.CLOSED,
    );
    assert.equal(await rig.eligible(CONTINUE), SESSION_CODES.CLOSED);
  });

for (const refused of [false, true])
  void test(`an API key waits for the owner when the owner closes a channel with a cut answer${refused ? ' and the close ends later' : ''}`, async (t) => {
    const rig = await closedChannelRig(t, 1, true);
    const seller = rig.f.a.seller();
    const { sellerNodeId } = rig.f.a.terms;
    const stopped = async () => {
      throw new Error('synthetic seller that stops');
    };
    const accept = t.mock.method(seller, 'acceptBlock', stopped);
    await assert.rejects(rig.ask(2));
    if (refused) {
      const close = t.mock.method(seller, 'close', stopped);
      await assert.rejects(rig.buyer.closeChannel(sellerNodeId, t.signal), {
        code: SESSION_CODES.UNVERIFIED,
      });
      close.mock.restore();
    }
    accept.mock.restore();
    if (refused) assert.equal(await rig.buyer.unresolved(sellerNodeId), false);
    else await rig.buyer.closeChannel(sellerNodeId, t.signal);
    assert.equal(
      (await rig.row())?.stored?.snapshot.state,
      SESSION_STATES.CLOSED,
    );
    assert.equal(await rig.eligible(CONTINUE), SESSION_CODES.CLOSED);
    assert.equal(await rig.eligible(CONTINUE, true), null);
  });

for (const [name, close] of Object.entries(OWNER_CLOSES))
  void test(`an API key waits for the owner who closes ${name} after an answer was cut before any payment`, async (t) => {
    const rig = await closedChannelRig(t, 1, true);
    const { sellerNodeId } = rig.f.a.terms;
    const seller = rig.f.a.seller();
    const stopped = async () => {
      throw new Error('synthetic seller that stops');
    };
    const release = seller.releaseUnbilled;
    seller.releaseUnbilled = stopped;
    const down = [
      t.mock.method(seller, 'checkpoint', stopped),
      t.mock.method(seller, 'close', stopped),
      t.mock.method(seller, 'snapshot', () => {
        throw new Error('synthetic seller that stops');
      }),
    ];
    await assert.rejects(rig.ask(2));
    const cut = await rig.row();
    assert.equal(cut?.stored?.pending, true);
    assert.equal(cut?.stored?.recoverable, false);
    await assert.rejects(close(rig, t), { code: SESSION_CODES.UNVERIFIED });
    assert.equal((await rig.row())?.stored?.closedByOwner, true);
    for (const method of down) method.mock.restore();
    seller.releaseUnbilled = release;
    assert.equal(await rig.buyer.unresolved(sellerNodeId), false);
    await sellerCloses(rig, t);
    assert.equal(await rig.eligible(CONTINUE), SESSION_CODES.CLOSED);
    assert.equal(await rig.eligible(CONTINUE, true), null);
  });

void test('a channel that its seller closed before the owner did does not make the API key wait', async (t) => {
  const rig = await closedChannelRig(t, 1);
  await sellerCloses(rig, t);
  await rig.buyer.settle(t.signal);
  assert.equal(await rig.eligible(CONTINUE), null);
});

void test('a question that was never recorded does not block a channel that its owner could not close', async (t) => {
  const rig = await closedChannelRig(t, 1);
  const nodeId = rig.f.a.terms.sellerNodeId;
  t.mock.method(rig.f.a.seller(), 'close', async () => {
    throw new Error('synthetic seller that stops');
  });
  await rig.buyer.closeChannel(nodeId, t.signal);
  await rig.buyer.close();
  assert.equal((await rig.row())?.stored?.closedByOwner, true);
  const pool = await rig.f.options.pool();
  const requestId = 'ab'.repeat(16);
  await pool.begin(nodeId, requestId);
  assert.equal(await pool.resolve(nodeId, requestId), true);
  assert.equal((await rig.row())?.requestId, null);
});
