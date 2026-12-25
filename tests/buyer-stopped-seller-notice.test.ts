import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  chatErrorMessage,
  chatErrorView,
  type ChatErrorView,
} from '@gyblos/buyer/chat-errors';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import * as retiring from '@gyblos/buyer/session-retirement';
import { noCandidateLeft } from '@gyblos/buyer/session-routing';
import { HTTP_STATUS } from '@gyblos/config';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import {
  createBuyerRouter,
  type BuyerRoutePorts,
} from '@gyblos/node/buyer-routing';
import { OVERBILLED_KINDS, PAID_BUYER_CODES } from '@gyblos/node/constants';

import { batchQuote } from './support/batch-quote';
import { inHome } from './support/buyer-home';
import { rechargingPool } from './support/recharging-pool';
import { none, POOL } from './support/session-retirement';

const START = 1_000_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const LISTED = { A: '900000', B: '900000', C: '1100000' } as const;
type Seller = keyof typeof LISTED;
const both = (price: string) => ({
  inputAtomicPerMtok: price,
  outputAtomicPerMtok: price,
});
const NO_SELLER = 'No seller is available for this model right now.';

interface Answer {
  result?: string;
  view?: ChatErrorView;
  message?: string;
}

async function ask(
  state: retiring.RetirementState,
  {
    listed = ['A'],
    closing = [],
    open = ['A', 'B', 'C'],
    doubtful = [],
    pinnedNodeId,
    ceiling = '1000000',
    retryAt,
    short,
    left,
    expiresAt = Number.MAX_SAFE_INTEGER,
    maxAtomic,
    usable,
  }: {
    listed?: Seller[];
    closing?: Seller[];
    open?: Seller[];
    doubtful?: Seller[];
    pinnedNodeId?: Seller;
    ceiling?: string;
    retryAt?: number;
    short?: Seller;
    left?: bigint;
    expiresAt?: number;
    maxAtomic?: string;
    usable?: Parameters<typeof retiring.refusals>[2];
  } = {},
) {
  const { quote: listing } = await batchQuote();
  const offer = { ...listing.offer, ...(maxAtomic && { maxAtomic }) };
  const quote = { ...listing, offer };
  const policy = parseBuyerRoutingPolicy({
    allowPinnedFallback: pinnedNodeId === undefined,
  });
  const paid: string[] = [];
  const waits: boolean[] = [];
  const long = retiring.refusals(
    state,
    {
      ...POOL,
      routing: policy,
      pinnedNodeId,
      doubtful: async () => doubtful,
    },
    usable ??
      (async (covers) =>
        open.filter(
          (nodeId) =>
            covers?.({
              nodeId,
              expiresAt,
              leftAtomic: left ?? BigInt(quote.offer.maxAtomic),
            }) ?? true,
        )),
    none,
  );
  const ports: BuyerRoutePorts<string> = {
    free: async () => assert.fail('free route'),
    async select(excluded, _signal, route) {
      const waited = route.awaitClosed === true;
      waits.push(waited);
      const nodeId = listed.find(
        (seller) =>
          !excluded.has(seller) &&
          (waited || !closing.includes(seller)) &&
          (route.pinnedNodeId ?? seller) === seller &&
          BigInt(LISTED[seller]) <=
            BigInt(route.priceCeilings.inputAtomicPerMtok),
      );
      if (!nodeId)
        throw new FreeSelectionFailure(
          { ok: false, code: SELLER_SELECTION_CODES.NO_CANDIDATES },
          retryAt,
        );
      const prices = both(LISTED[nodeId]);
      return {
        nodeId,
        quote: { ...quote, offer: { ...quote.offer, prices } },
      };
    },
    paid: ({ nodeId }) =>
      long.paid(nodeId, async () => {
        paid.push(nodeId);
        if (nodeId === short)
          throw new InsufficientWalletBalanceError({
            required_atomic: '1000000',
            balance_atomic: '0',
            network: 'network',
            mint: 'mint',
            deposit_address: 'wallet',
          });
        return nodeId;
      }),
  };
  const router = createBuyerRouter({
    policy,
    pinnedNodeId,
    priceCeilings: both(ceiling),
    unresolved: async () => false,
    reference: async () => undefined,
    noCandidates: noCandidateLeft,
  });
  try {
    const answer: Answer = await router
      .execute(long.route(ports), new AbortController().signal)
      .then(
        ({ result }) => ({ result }),
        async (error: unknown) => {
          const told = await Promise.resolve()
            .then(() => long.fail((outcome) => outcome)(error))
            .catch((outcome: unknown) => outcome);
          const view = chatErrorView(told, classifyPaidError);
          return { view, message: chatErrorMessage(view) };
        },
      );
    return { ...answer, paid, waits };
  } finally {
    await router.close();
  }
}

function marked(sellers: readonly Seller[]) {
  const state: retiring.RetirementState = {};
  const { onOverbilled } = retiring.overbilledPort(state);
  for (const seller of sellers)
    onOverbilled(seller, OVERBILLED_KINDS.IMPOSSIBLE);
  return state;
}
const says = (minutes: number) =>
  `Seller paused for ${minutes} min: its bills looked too high.`;

void test('when the only seller is paused for its bills, the answer says for how long, sends nothing and says when to try again', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const state = marked(['A']);
  for (const [passed, minutes] of [
    [0, 60],
    [1, 60],
    [MINUTE, 59],
    [HOUR - MINUTE - 1, 2],
    [HOUR - 1, 1],
  ] as const) {
    t.mock.timers.setTime(START + passed);
    const { view, message, paid } = await ask(state);
    assert.equal(message, says(minutes));
    assert.equal(view?.code, PAID_BUYER_CODES.SELLER_STOPPED);
    assert.equal(view?.status, HTTP_STATUS.serviceUnavailable);
    assert.equal(view?.cooldownUntil, START + HOUR);
    assert.deepEqual([view?.neverSent, view?.uncharged], [true, true]);
    assert.deepEqual(paid, []);
  }
  t.mock.timers.setTime(START + HOUR);
  assert.equal((await ask(state)).result, 'A');
});

void test('with several paused sellers, the answer names the time of the one that comes back first', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const state = marked(['B']);
  t.mock.timers.setTime(START + 40 * MINUTE);
  retiring.overbilledPort(state).onOverbilled('A', OVERBILLED_KINDS.IMPOSSIBLE);
  const { message } = await ask(state, { listed: ['A', 'B'] });
  assert.equal(message, says(20));
});

void test('a seller fixed by the person says that it is paused too', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const { message } = await ask(marked(['A']), {
    listed: ['A', 'B'],
    pinnedNodeId: 'A',
  });
  assert.equal(message, says(60));
});

void test('another seller that can answer takes the question, and nobody hears about the pause', async () => {
  const { result } = await ask(marked(['A']), { listed: ['A', 'B'] });
  assert.equal(result, 'B');
});

void test('another seller whose last connection is still closing is waited for only when nobody else can answer', async () => {
  const late = await ask(marked(['A']), {
    listed: ['A', 'B'],
    closing: ['B'],
  });
  assert.deepEqual([late.result, late.waits], ['B', [false, false, true]]);
  const ready = await ask(marked(['A']), { listed: ['A', 'B'] });
  assert.deepEqual([ready.result, ready.waits], ['B', [false, false]]);
  const alone = await ask(marked(['A']));
  assert.equal(alone.view?.code, PAID_BUYER_CODES.SELLER_STOPPED);
  assert.deepEqual(alone.waits, [false, false, true]);
  const nobody = await ask({}, { listed: ['B'], closing: ['B'] });
  assert.deepEqual([nobody.message, nobody.waits], [NO_SELLER, [false]]);
});

void test('the pause is not blamed when something else also keeps that seller away', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const undelivered = marked(['A']);
  retiring.undeliveredPort(undelivered).onUndelivered('A');
  for (const [reason, state, options] of [
    ['it is not listed', marked(['A']), { listed: [] }],
    ['it is above the price limit', marked(['C']), { listed: ['C'] }],
    ['it has no open channel', marked(['A']), { open: [] }],
    [
      'its open channel cannot pay for this question',
      marked(['A']),
      { left: 1n },
    ],
    [
      'its open channel ends with the pause',
      marked(['A']),
      { expiresAt: START + HOUR },
    ],
    ['its last payment is in doubt', marked(['A']), { doubtful: ['A'] }],
    ['it did not deliver a paid answer', undelivered, {}],
  ] as const) {
    const { message } = await ask(state, {
      ...options,
      listed: [...('listed' in options ? options.listed : (['A'] as const))],
      open: [...('open' in options ? options.open : (['A', 'C'] as const))],
      doubtful: [...('doubtful' in options ? options.doubtful : [])],
    });
    assert.doesNotMatch(message ?? '', /paused/u, reason);
  }
});

void test('a seller that is back before the paused one, or a wallet to fund, keeps its own answer', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const sooner = await ask(marked(['A']), { retryAt: START + 30_000 });
  assert.equal(sooner.view?.cooldownUntil, START + 30_000);
  assert.doesNotMatch(sooner.message ?? '', /paused/u);
  const short = await ask(marked(['A']), {
    listed: ['A', 'B'],
    open: ['A'],
    short: 'B',
  });
  assert.equal(short.view?.code, PAID_BUYER_CODES.INSUFFICIENT_WALLET_BALANCE);
});

void test('a model without sellers keeps the sentence it had', async () => {
  const { message } = await ask({}, { listed: [] });
  assert.equal(message, NO_SELLER);
});

void test('a paused seller with a recharged channel is measured with the money that the recharge added', async (t) => {
  const f = await rechargingPool(t);
  const state: retiring.RetirementState = {};
  f.clock.now -= 20 * MINUTE;
  retiring.overbilledPort(state).onOverbilled('A', OVERBILLED_KINDS.IMPOSSIBLE);
  f.clock.now += 20 * MINUTE;
  await f.ask(1798, 1998);
  const { terms, snapshot, recharged } = await f.until(
    (row) => row.recharged && !row.recharged.pendingAtomic,
  );
  const left =
    BigInt(recharged?.depositAtomic ?? 0) - BigInt(snapshot.cumulativeAtomic);
  assert.ok(left > BigInt(terms.depositAtomic) - 1n);
  const usable: Parameters<typeof retiring.refusals>[2] = async (covers) => {
    const rows = await retiring.usableChannels(
      state,
      (channel) => covers?.({ ...channel, nodeId: 'A' }) ?? true,
    );
    return rows.map(() => 'A');
  };
  const told = (maxAtomic: bigint) =>
    ask(state, { usable, maxAtomic: String(maxAtomic) });
  await inHome(join(f.rig.root, 'multi'), async () => {
    assert.equal((await told(left)).message, says(40));
    assert.doesNotMatch((await told(left + 1n)).message ?? '', /paused/u);
  });
});
