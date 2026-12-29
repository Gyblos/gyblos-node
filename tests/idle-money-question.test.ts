import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { paidRequote, requotedPaidAttempt } from '@gyblos/buyer/paid-attempt';
import * as retiring from '@gyblos/buyer/session-retirement';
import { noCandidateLeft } from '@gyblos/buyer/session-routing';
import {
  BATCH_SESSION_DEFAULTS,
  BUYER_IDLE_CLOSES,
} from '@gyblos/config/batch-session';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import {
  createBuyerRouter,
  type BuyerRoutePorts,
} from '@gyblos/node/buyer-routing';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { idleMarket } from './support/idle-market';
import { none, POOL, prices } from './support/session-retirement';

type Market = Awaited<ReturnType<typeof idleMarket>>;
const moved = ({ sent }: Market) => [sent('deposit'), sent('refund')];
const short = (balance: string) => (error: unknown) =>
  error instanceof InsufficientWalletBalanceError &&
  error.shortfall.balance_atomic === balance;

function poolOf(
  t: TestContext,
  { f }: Market,
  options: Partial<Parameters<typeof createBuyerSessionPool>[0]> = {},
) {
  const buyer = createBuyerSessionPool({ ...f.options, ...options });
  t.after(buyer.close);
  return buyer;
}

async function routedPastFirst(t: TestContext, idle: 1 | 2) {
  const rig = await idleMarket(t, idle);
  const { f, sent, asking, questions } = rig;
  const state: retiring.RetirementState = {};
  const { sparesIdle } = retiring.channels(state, async () => undefined);
  const buyer = poolOf(t, rig, { sparesIdle });
  await asking(buyer)(rig.idle, 1);
  if (idle === 2) await asking(buyer)(rig.other, 10);
  const ids = f.rigs.map(({ terms }) => terms.sellerNodeId);
  const ended = new AbortController();
  let quotes = 100;
  const select: BuyerRoutePorts<string>['select'] = async (
    excluded,
    _signal,
    { pinnedNodeId },
  ) => {
    const index = [2, 3].find(
      (at) =>
        !excluded.has(ids[at]!) &&
        (pinnedNodeId ?? ids[at]) === ids[at] &&
        !(at === 2 && sent('refund') > 0),
    );
    if (index === undefined)
      throw new FreeSelectionFailure({
        ok: false,
        code: SELLER_SELECTION_CODES.NO_CANDIDATES,
      });
    const quote = await f.offers[index]!.quote(quotes++);
    questions.set(quote.offer.requestId, {
      ended: ended.signal,
      fixed: false,
    });
    return { nodeId: ids[index]!, quote };
  };
  const usable = async () =>
    (await inspectBatchPool(f.paths))
      .filter(({ stored }) => stored?.snapshot.state === SESSION_STATES.OPEN)
      .map(({ terms }) => terms.sellerNodeId);
  const router = createBuyerRouter({
    policy: POOL.routing,
    priceCeilings: prices,
    unresolved: async () => false,
    reference: async () => prices,
    noCandidates: noCandidateLeft,
  });
  t.after(router.close);
  const long = retiring.refusals(state, POOL, usable, none);
  const routed = long.route<string>({
    takeRefusal: long.takeRefusal,
    select,
    free: async () => assert.fail('free route'),
    paid: (winner, signal) =>
      long.paid(winner.nodeId, () =>
        requotedPaidAttempt(
          async ({ nodeId, quote }) =>
            (
              await buyer.execute(
                quote,
                f.offers[ids.indexOf(nodeId)]!.input,
                signal,
              )
            ).value.text,
          winner,
          paidRequote(select, signal, false, async () => false),
        ),
      ),
  });
  const { result } = await router
    .execute(routed, AbortSignal.timeout(20_000))
    .finally(() => ended.abort());
  return { result, rig };
}

for (const idle of [1, 2] as const)
  void test(`a question takes the money it freed to its next seller when the first gives no new quote (${idle} idle)`, async (t) => {
    const { result, rig } = await routedPastFirst(t, idle);
    assert.equal(result, 'ok!');
    assert.deepEqual(moved(rig), [idle + 1, 1]);
  });

void test('the money that a cancelled question freed is free at once', async (t) => {
  const rig = await idleMarket(t, 1);
  const ask = rig.asking(poolOf(t, rig));
  await ask(rig.idle, 1);
  await assert.rejects(
    ask(rig.third, 20, () => Promise.reject(new Error('Synthetic cancel'))),
    /Synthetic cancel/,
  );
  const started = performance.now();
  assert.equal((await ask(rig.fourth, 40)).value.text, 'ok!');
  assert.ok(
    performance.now() - started < BATCH_SESSION_DEFAULTS.freedDepositMs / 2,
  );
  assert.deepEqual(moved(rig), [2, 1]);
});

void test('another question waits for the money a question freed, and does not take it', async (t) => {
  const rig = await idleMarket(t, 1);
  const buyer = poolOf(t, rig);
  const ask = rig.asking(buyer);
  await ask(rig.idle, 1);
  let requoting = true;
  let rival: Promise<boolean> | undefined;
  const first = ask(rig.third, 20, async () => {
    rival = ask(rig.fourth, 40).then(
      () => !requoting,
      (error: unknown) => !requoting && short('0')(error),
    );
    await delay(500);
    requoting = false;
  });
  assert.equal((await first).value.text, 'ok!');
  assert.equal(await rival, true);
});

void test('a preparation that cannot use the money a question freed is told the real balance', async (t) => {
  const rig = await idleMarket(t, 1);
  const buyer = poolOf(t, rig);
  const ask = rig.asking(buyer);
  await ask(rig.idle, 1);
  const real = async () => {
    const spare = await rig.fourth.quote(40);
    await assert.rejects(buyer.prepare(spare, t.signal), short('20000'));
  };
  assert.equal((await ask(rig.third, 20, real)).value.text, 'ok!');
  assert.deepEqual(moved(rig), [2, 1]);
});

void test('a question that never ends keeps the money it freed for a short time only', async (t) => {
  const rig = await idleMarket(t, 1);
  const buyer = poolOf(t, rig);
  const ask = rig.asking(buyer);
  await ask(rig.idle, 1);
  let answer = '';
  const stuck = ask(rig.third, 20, async () => {
    answer = (await ask(rig.fourth, 40)).value.text;
    throw new Error('Synthetic end');
  });
  await assert.rejects(stuck, /Synthetic end/);
  assert.equal(answer, 'ok!');
  assert.deepEqual(moved(rig), [2, 1]);
});

void test('a question whose refund the wallet shows late closes no second channel', async (t) => {
  const rig = await idleMarket(t, 2);
  let late = 1;
  const buyer = poolOf(t, rig, {
    pool: async () => {
      const pool = await rig.f.options.pool();
      return {
        ...pool,
        spendableBalance: async (...asked) => {
          const read = await pool.spendableBalance!(...asked);
          if (rig.sent('refund') !== 1 || late === 0) return read;
          late--;
          return '0';
        },
      };
    },
  });
  const ask = rig.asking(buyer);
  await ask(rig.idle, 1);
  await ask(rig.other, 10);
  assert.equal((await ask(rig.third, 20)).value.text, 'ok!');
  assert.equal(late, 0);
  assert.deepEqual(moved(rig), [3, 1]);
});

void test('a question that the key cannot pay closes no channel', async (t) => {
  const rig = await idleMarket(t, 1);
  let left = 1;
  const limit = new Error('Synthetic key limit');
  const buyer = poolOf(t, rig, {
    authorizeRequest: async () => {
      if (left-- <= 0) throw limit;
      return undefined;
    },
  });
  const ask = rig.asking(buyer);
  await ask(rig.idle, 1);
  await assert.rejects(ask(rig.third, 20), limit);
  assert.deepEqual(moved(rig), [1, 0]);
});

const { maxCloses, windowMs } = BUYER_IDLE_CLOSES;
void test('questions without a chosen seller close a limited number of idle channels in a time window', async (t) => {
  const sellers = Array.from({ length: maxCloses + 3 }, (_, index) =>
    (0x34 + index).toString(16),
  );
  const rig = await idleMarket(t, 1, sellers);
  const { f, sent } = rig;
  let at = f.options.now();
  const policy = { ...f.options.policy };
  const ask = rig.asking(poolOf(t, rig, { now: () => at, policy }));
  const turn = async (index: number, first = index * 10 + 1, fixed = false) =>
    (await ask(f.offers[index]!, first, async () => {}, fixed)).value.text;
  for (let index = 0; index <= maxCloses; index++) {
    assert.equal(await turn(index), 'ok!');
    assert.equal(sent('refund'), index);
  }
  const eleventh = maxCloses + 1;
  await assert.rejects(turn(eleventh), short('0'));
  assert.equal(sent('refund'), maxCloses);
  assert.equal(await turn(maxCloses, 500), 'ok!');
  assert.equal(await turn(eleventh, 510, true), 'ok!');
  assert.equal(sent('refund'), eleventh);
  await assert.rejects(turn(eleventh + 1), short('0'));
  at += windowMs;
  policy.lifetimeMs -= windowMs;
  for (const { time } of f.rigs) time(at);
  await turn(eleventh + 1, 520).catch(() => undefined);
  assert.deepEqual(moved(rig), [eleventh + 2, eleventh + 1]);
});
