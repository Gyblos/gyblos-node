import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { requotedPaidAttempt } from '@gyblos/buyer/paid-attempt';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  InsufficientWalletBalanceError,
  UnsentBalanceFreeingError,
} from '@gyblos/node/buyer-paid-error';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { poolWalletFunding } from '@gyblos/node/buyer-wallet-check';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';

import { batchDeferred } from './support/batch-deferred';
import { multisellerLoopback } from './support/multiseller-session';

const DEPOSIT = 20_000;
const SELLERS = 4;

async function market(t: TestContext, deposits: number) {
  const sent = (name: string) =>
    f.rigs.flatMap((rig) => rig.calls).filter((call) => call === name).length;
  const wallet: Parameters<typeof poolWalletFunding>[0] = async (
    _terms,
    _signal,
    unconfirmed = [],
  ) => {
    const rows = await inspectBatchPool(f.paths);
    const signed = unconfirmed.filter(({ channelId }) => {
      const row = rows.find(
        ({ stored }) => stored?.snapshot.channelId === channelId,
      );
      return !f.rigs.some(
        ({ terms, calls }) =>
          terms.sellerNodeId === row?.terms.sellerNodeId &&
          calls.includes('deposit'),
      );
    }).length;
    return String(
      DEPOSIT * (deposits - sent('deposit') - signed + sent('refund')),
    );
  };
  const f = await multisellerLoopback(
    null,
    String(DEPOSIT),
    poolWalletFunding(wallet),
    {
      buyerNodeId: '12'.repeat(32),
      sellers: ['34', '56', '78', '9a'].map((byte) => byte.repeat(32)),
    },
    wallet,
  );
  t.after(f.close);
  const [idle, other, third, fourth] = f.offers;
  assert.ok(idle && other && third && fourth);
  const asking =
    (buyer: ReturnType<typeof createBuyerSessionPool>) =>
    async (
      offer: typeof idle,
      first: number,
      beforeRequote: () => Promise<unknown> = async () => {},
    ) => {
      let quotes = first;
      const winner = async () => {
        if (quotes > first) await beforeRequote();
        const quote = await offer.quote(quotes++);
        return { nodeId: quote.offer.nodeId, quote };
      };
      return requotedPaidAttempt(
        ({ quote }) => buyer.execute(quote, offer.input, t.signal),
        await winner(),
        winner,
      );
    };
  const duringRelease = (run: () => Promise<unknown>, rig = f.a) => {
    const { observe } = rig.sellerOptions;
    let observed = 0;
    rig.sellerOptions.observe = async (id) => {
      if (++observed === 2) await run();
      return observe(id);
    };
  };
  return { f, sent, idle, other, third, fourth, asking, duringRelease };
}

void test('two questions that choose the same idle deposit at the same moment are both answered', async (t) => {
  const { f, sent, idle, other, third, fourth, asking, duringRelease } =
    await market(t, SELLERS / 2);
  const chosen = batchDeferred<void>();
  let releasing = false;
  const buyer = createBuyerSessionPool({
    ...f.options,
    pool: async () => {
      const pool = await f.options.pool();
      return {
        ...pool,
        budget: async () => {
          if (releasing) {
            releasing = false;
            asked.push(ask(fourth, 40));
            await chosen.promise;
          }
          return pool.budget();
        },
      };
    },
  });
  t.after(buyer.close);
  const ask = asking(buyer);
  await ask(idle, 1);
  await ask(other, 10);
  duringRelease(async () => {
    chosen.resolve();
    await delay(300);
  });
  releasing = true;
  const asked = [ask(third, 20)];
  await asked[0];
  const answers = await Promise.all(asked);
  assert.deepEqual(
    answers.map((answer) => answer.value.text),
    ['ok!', 'ok!'],
  );
  assert.deepEqual([sent('deposit'), sent('refund')], [SELLERS, SELLERS / 2]);
});

void test('a question that waited for a release is answered while the check of another channel is still running', async (t) => {
  const { f, sent, idle, other, third, fourth, asking, duringRelease } =
    await market(t, SELLERS / 2);
  const earlier = createBuyerSessionPool(f.options);
  await asking(earlier)(idle, 1);
  await asking(earlier)(other, 10);
  await earlier.close();
  const { expiredCheckMs } = BATCH_SESSION_DEFAULTS;
  const now = f.options.now() + expiredCheckMs;
  for (const rig of f.rigs) rig.time(now);
  const { policy } = f.options;
  const buyer = createBuyerSessionPool({
    ...f.options,
    policy: { ...policy, lifetimeMs: policy.lifetimeMs - expiredCheckMs },
  });
  t.after(buyer.close);
  const ask = asking(buyer);
  const checking = batchDeferred<void>();
  const checked = batchDeferred<void>();
  const { observe } = f.a.sellerOptions;
  f.a.sellerOptions.observe = async (id) => {
    checking.resolve();
    await checked.promise;
    return observe(id);
  };
  let running = true;
  const pass = buyer.returnExpired(t.signal).finally(() => {
    running = false;
  });
  await checking.promise;
  let waited: Promise<[string, boolean]> | undefined;
  duringRelease(async () => {
    waited = ask(fourth, 40)
      .then(({ value }): [string, boolean] => [value.text, running])
      .finally(checked.resolve);
    await delay(300);
  }, f.b);
  assert.equal((await ask(third, 20, async () => waited)).value.text, 'ok!');
  assert.deepEqual(await waited, ['ok!', true]);
  await pass;
  assert.deepEqual([sent('deposit'), sent('refund')], [SELLERS, SELLERS / 2]);
});

for (const rival of ['question that may not free deposits', 'preparation'])
  void test(`a ${rival} does not wait for the deposit another question is freeing, so that question keeps it`, async (t) => {
    const { f, sent, idle, third, fourth, asking, duringRelease } =
      await market(t, 1);
    const spared = await fourth.quote(40);
    const buyer = createBuyerSessionPool({
      ...f.options,
      idleSellers: (requestId) =>
        requestId === spared.offer.requestId ? new Set() : undefined,
    });
    t.after(buyer.close);
    const ask = asking(buyer);
    await ask(idle, 1);
    let freeing = true;
    let refused: Promise<boolean> | undefined;
    duringRelease(async () => {
      const other =
        rival === 'preparation'
          ? buyer.prepare(spared, t.signal)
          : buyer.execute(spared, fourth.input, t.signal);
      refused = other.then(
        () => false,
        (error) => error instanceof InsufficientWalletBalanceError && freeing,
      );
      await delay(500);
      freeing = false;
    });
    assert.equal((await ask(third, 20, () => delay(500))).value.text, 'ok!');
    assert.equal(await refused, true);
    assert.deepEqual([sent('deposit'), sent('refund')], [2, 1]);
  });

void test('questions that were waiting when a close failed do not repeat it, and a later question does', async (t) => {
  const { f, sent, idle, other, third, fourth, asking } = await market(t, 1);
  let askedAt = Infinity;
  const buyer = createBuyerSessionPool({
    ...f.options,
    askedAt: () => askedAt,
  });
  t.after(buyer.close);
  const ask = asking(buyer);
  await ask(idle, 1);
  let closes = 0;
  const close = t.mock.method(f.a.seller(), 'close', async () => {
    closes++;
    await delay(300);
    throw new Error('Synthetic close without an answer');
  });
  const freeing = (error: unknown) =>
    error instanceof UnsentBalanceFreeingError;
  askedAt = performance.now();
  await Promise.all([
    assert.rejects(ask(other, 10), freeing),
    assert.rejects(ask(third, 20), freeing),
  ]);
  await assert.rejects(ask(fourth, 40), freeing);
  assert.equal(closes, 1);
  assert.deepEqual([sent('deposit'), sent('refund')], [1, 0]);
  close.mock.restore();
  askedAt = performance.now();
  assert.equal((await ask(fourth, 50)).value.text, 'ok!');
  assert.deepEqual([sent('deposit'), sent('refund')], [2, 1]);
});

void test('a question that may free only the deposit of a stopped seller closes that channel and no other', async (t) => {
  const { f, idle, other, third, asking } = await market(t, SELLERS / 2);
  const stopped = f.b.terms.sellerNodeId;
  const buyer = createBuyerSessionPool({
    ...f.options,
    idleSellers: () => new Set([stopped]),
  });
  t.after(buyer.close);
  const ask = asking(buyer);
  await ask(idle, 1);
  await ask(other, 10);
  assert.equal((await ask(third, 20)).value.text, 'ok!');
  assert.deepEqual(
    f.rigs.map(({ calls }) => calls.filter((call) => call === 'refund').length),
    [0, 1, 0, 0],
  );
});

void test('the deposit of a stopped seller with a payment in doubt is never freed', async (t) => {
  const { f, sent, idle, third, asking } = await market(t, 1);
  const stopped = f.a.terms.sellerNodeId;
  const buyer = createBuyerSessionPool({
    ...f.options,
    idleSellers: () => new Set([stopped]),
  });
  t.after(buyer.close);
  t.mock.method(f.a.seller(), 'accept', async () => {
    throw new Error('Synthetic lost approval');
  });
  const ask = asking(buyer);
  await ask(idle, 1);
  assert.equal(await buyer.unresolved(stopped), true);
  await assert.rejects(ask(third, 20), InsufficientWalletBalanceError);
  assert.deepEqual([sent('deposit'), sent('refund')], [1, 0]);
  assert.equal(await buyer.unresolved(stopped), true);
});
