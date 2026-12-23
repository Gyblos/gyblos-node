import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { listBuyerChannels } from '@gyblos/node/buyer-channels';
import { buyerRecoveryChannels } from '@gyblos/node/buyer-recovery-channels';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  inspectBatchPool,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';
import {
  BATCH_METHODS,
  BatchChannelError,
} from '@gyblos/protocol/batch-channel';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  blockProduct,
  blockTestMeter,
  configureBlockEngine,
} from './support/batch-block-product';
import { batchPrepareFixture } from './support/batch-prepare';
import { sessionRig } from './support/batch-session';
import { multisellerLoopback } from './support/multiseller-session';
import { refusedOpening } from './support/refused-opening';
import { blockIntent } from './support/session-block-intent';

type Pool = ReturnType<typeof createBuyerSessionPool>;
const ANSWER = 'ok!';
const PRICE = '40';

async function signedOnly(t: TestContext) {
  const f = await batchPrepareFixture();
  t.after(f.close);
  const methods: string[] = [];
  let refusing = true;
  f.intercept(async (...args) => {
    const { method } = args[0];
    methods.push(method);
    if (refusing && method === BATCH_METHODS.APPROVE)
      throw new BatchChannelError(SESSION_CODES.BUSY);
    return f.service.exchange(...args);
  });
  const answer = await f.buyer
    .execute(await f.offers.quote(1), f.offers.input)
    .catch(() => undefined);
  methods.length = 0;
  return {
    ...f,
    answer,
    methods,
    accept: () => {
      refusing = false;
    },
  };
}

async function signedInPool(t: TestContext) {
  const f = await multisellerLoopback(null);
  const buyer = createBuyerSessionPool(f.options);
  t.after(async () => {
    await buyer.close();
    await f.close();
  });
  const accept = t.mock.method(f.a.seller(), 'accept', async () => {
    throw new BatchChannelError(SESSION_CODES.BUSY);
  });
  const ask = async (index: 0 | 1, request: number) =>
    buyer.execute(
      await f.offers[index]!.quote(request),
      f.offers[index]!.input,
      t.signal,
    );
  const row = async () =>
    (await inspectBatchPool(f.paths)).find(
      (entry) => entry.terms.sellerNodeId === f.a.terms.sellerNodeId,
    );
  return { f, buyer, ask, row, accept: () => accept.mock.restore() };
}

void test('an answer signed in a pool is delivered and its payment waits only at that seller', async (t) => {
  const { f, buyer, ask, row, accept } = await signedInPool(t);
  const { value, approval } = await ask(0, 1);
  assert.equal(value.text, ANSWER);
  assert.equal(approval.approvedAtomic, PRICE);
  assert.equal((await row())?.stored?.pending, true);
  assert.deepEqual(await buyer.doubtful(), [f.a.terms.sellerNodeId]);
  assert.equal((await ask(1, 2)).value.text, ANSWER);
  accept();
  assert.equal(await buyer.unresolved(f.a.terms.sellerNodeId), false);
  assert.equal(f.a.seller().snapshot().cumulativeAtomic, PRICE);
  assert.equal((await ask(0, 3)).value.text, ANSWER);
  assert.equal(f.a.seller().snapshot().cumulativeAtomic, '80');
  assert.equal(f.offers[0]!.generations(), 2);
});

void test('the running buyer sends a pending signature again without another question', async (t) => {
  const { f, buyer, ask, row, accept } = await signedInPool(t);
  await buyer.followDoubts();
  assert.equal((await ask(0, 1)).value.text, ANSWER);
  accept();
  await t.waitFor(async () => assert.equal((await row())?.requestId, null), {
    timeout: 10_000,
  });
  assert.equal(f.a.seller().snapshot().cumulativeAtomic, PRICE);
  assert.equal(f.offers[0]!.generations(), 1);
});

void test('closing one channel sends its pending signature before the close', async (t) => {
  const { f, buyer, ask, accept } = await signedInPool(t);
  await ask(0, 1).catch(() => undefined);
  accept();
  const closed = await buyer.closeChannel(f.a.terms.sellerNodeId, t.signal);
  assert.equal(closed.settlement?.chargedAtomic, PRICE);
  assert.equal(f.offers[0]!.generations(), 1);
});

void test('a close pays an answer whose signature had not reached the seller', async (t) => {
  const f = await signedOnly(t);
  f.accept();
  const settled = await f.buyer.close();
  assert.equal(settled.chargedAtomic, PRICE);
  assert.deepEqual(f.methods, [BATCH_METHODS.APPROVE, BATCH_METHODS.CLOSE]);
});

void test('a close waits while the seller cannot take the pending signature', async (t) => {
  const f = await signedOnly(t);
  await assert.rejects(f.buyer.close(), { code: SESSION_CODES.BUSY });
  assert.deepEqual(f.methods, [BATCH_METHODS.APPROVE]);
  assert.deepEqual(f.rig.calls, ['deposit']);
});

void test('a seller that refuses a pending signature does not keep the channel open', async (t) => {
  const f = await signedOnly(t);
  f.intercept(async (...args) => {
    f.methods.push(args[0].method);
    if (args[0].method === BATCH_METHODS.APPROVE)
      throw new BatchChannelError(SESSION_CODES.BINDING);
    return f.service.exchange(...args);
  });
  assert.equal((await f.buyer.close()).chargedAtomic, '0');
  assert.deepEqual(f.methods, [BATCH_METHODS.APPROVE, BATCH_METHODS.CLOSE]);
});

async function lostPart(t: TestContext, lost: (terminal: boolean) => boolean) {
  const f = await blockProduct();
  t.after(f.close);
  const seller = f.f.seller();
  const accept = seller.acceptBlock.bind(seller);
  const refusing = t.mock.method(
    seller,
    'acceptBlock',
    async (...args: Parameters<typeof accept>) => {
      if (lost(args[0].terminal)) throw new Error('synthetic lost signature');
      return accept(...args);
    },
  );
  let shown = '';
  await assert.rejects(
    f.buyer.execute(
      await f.offers.quote(1),
      f.offers.input,
      t.signal,
      async (text) => {
        shown += text;
      },
    ),
  );
  refusing.mock.restore();
  await f.buyer.settled();
  await f.wire.settled();
  const settled = await f.buyer.close();
  assert.equal(f.offers.generations(), 1);
  return { shown, chargedAtomic: settled.chargedAtomic };
}

void test('a part that was signed is shown when its signature is lost, and the close charges it', async (t) => {
  assert.deepEqual(await lostPart(t, () => true), {
    shown: 'aa ',
    chargedAtomic: '32',
  });
});

void test('a close does not charge a last part that was signed but never shown', async (t) => {
  assert.deepEqual(await lostPart(t, (terminal) => terminal), {
    shown: 'aa bb ',
    chargedAtomic: '56',
  });
});

for (const [name, settle] of [
  [
    'closing one channel',
    async (pool: Pool, seller: string, signal: AbortSignal) => {
      const { settlement } = await pool.closeChannel(seller, signal);
      assert.equal(settlement?.chargedAtomic, '56');
    },
  ],
  [
    'checking a pending payment',
    async (pool: Pool, seller: string) => {
      assert.equal(await pool.unresolved(seller), false);
    },
  ],
] as const)
  void test(`${name} does not charge a last part that was signed but never shown, and the seller can open a new channel`, async (t) => {
    const f = await multisellerLoopback(
      null,
      undefined,
      undefined,
      undefined,
      undefined,
      true,
    );
    for (const offers of f.offers) configureBlockEngine(offers);
    const pool = createBuyerSessionPool({
      ...f.options,
      meter: blockTestMeter,
    });
    t.after(async () => {
      await pool.close();
      await f.close();
    });
    const seller = f.a.seller();
    const accept = seller.acceptBlock.bind(seller);
    const lost = t.mock.method(
      seller,
      'acceptBlock',
      async (...args: Parameters<typeof accept>) => {
        if (args[0].terminal) throw new Error('synthetic lost signature');
        return accept(...args);
      },
    );
    let shown = '';
    await assert.rejects(
      pool.execute(
        await f.offers[0]!.quote(1),
        f.offers[0]!.input,
        t.signal,
        async (text) => {
          shown += text;
        },
      ),
    );
    lost.mock.restore();
    assert.equal(shown, 'aa bb ');
    await settle(pool, f.a.terms.sellerNodeId, t.signal);
    assert.equal(seller.snapshot().cumulativeAtomic, '56');
    const home = { GYBLOS_HOME: join(f.a.root, 'multi') };
    const [listed] = await listBuyerChannels(home, f.a.now());
    assert.equal(listed?.usedAtomic, '56');
    assert.equal(
      BigInt(listed.usedAtomic) + BigInt(listed.returnsAtomic ?? '0'),
      BigInt(listed.depositAtomic),
    );
    const [recovery] = await buyerRecoveryChannels(home);
    assert.equal(recovery?.spentAtomic, '56');
    f.a.time(f.a.now() + 1);
    await assert.rejects(
      pool.execute(
        await f.offers[0]!.quote(2),
        {
          ...f.offers[0]!.input,
          messages: [{ role: 'user', content: 'another question' }],
        },
        t.signal,
      ),
      refusedOpening,
    );
    const row = (await inspectBatchPool(f.paths)).find(
      (entry) => entry.terms.sellerNodeId === f.a.terms.sellerNodeId,
    );
    assert.equal(row?.stored?.snapshot.channelId, '');
    assert.equal(row.priorSpentAtomic, '56');
  });

void test('a channel closed before the only part of an answer was paid owes nothing for it', async (t) => {
  const f = await blockProduct({
    offer: (offers) =>
      offers.generate(async (input) => {
        await input.onText?.('x');
        return {
          text: 'x',
          finishReason: ENGINE_DONE_REASONS.STOP,
          usage: {
            inputTokens: 2,
            outputTokens: 1,
            totalDurationNs: 0,
            loadDurationNs: 0,
            inputDurationNs: 0,
            outputDurationNs: 0,
          },
        };
      }),
  });
  t.after(f.close);
  const refusing = t.mock.method(f.f.seller(), 'acceptBlock', async () => {
    throw new Error('synthetic lost signature');
  });
  await assert.rejects(
    f.buyer.execute(await f.offers.quote(1), f.offers.input, t.signal),
  );
  refusing.mock.restore();
  await f.buyer.settled();
  await f.wire.settled();
  assert.equal((await f.buyer.close()).chargedAtomic, '0');
  const stored = await inspectBatchSession(f.f.buyerOptions.paths);
  assert.notEqual(stored?.snapshot.cumulativeAtomic, '0');
  assert.equal(stored?.archivedProof, true);
  assert.equal(stored.recoverable, false);
  assert.equal(stored.interruptedQuestions, undefined);
});

void test('a part that was signed is shown when the question is cancelled right after', async (t) => {
  const f = await blockProduct();
  t.after(f.close);
  const cancel = new AbortController();
  const approve = f.f.buyer.approveBlock.bind(f.f.buyer);
  t.mock.method(
    f.f.buyer,
    'approveBlock',
    async (...args: Parameters<typeof approve>) => {
      const voucher = await approve(...args);
      cancel.abort();
      return voucher;
    },
  );
  let shown = '';
  await assert.rejects(
    f.buyer.execute(
      await f.offers.quote(1),
      f.offers.input,
      cancel.signal,
      async (text) => {
        shown += text;
      },
    ),
  );
  await f.buyer.settled();
  await f.wire.settled();
  assert.equal((await f.buyer.close()).chargedAtomic, '32');
  assert.equal(shown, 'aa ');
});

for (const terminal of [true, false])
  void test(`a channel closed before a saved part was signed owes nothing for it (last part: ${terminal})`, async (t) => {
    const f = await sessionRig();
    t.after(f.dispose);
    await f.open();
    const request = f.request(1);
    await f.buyer.beginBlocks(request, 'ab'.repeat(32));
    await f.seller().reserveBlocks(request, f.terms.buyerNodeId);
    const part = blockIntent(request, 0, '10', terminal);
    await f.seller().checkpoint(part);
    let checks = 0;
    await assert.rejects(
      f.buyer.approveBlock(part, '10', () => {
        if (++checks === 2) throw new Error('synthetic end of time');
      }),
    );
    await f.seller().close();
    await f.buyer.reconcile((id) => f.observeAt(f.sellerOptions.paths, id));
    const stored = await inspectBatchSession(f.buyerOptions.paths);
    assert.equal(stored?.snapshot.cumulativeAtomic, '0');
    assert.equal(stored.archivedProof, true);
    assert.equal(stored.recoverable, false);
  });
