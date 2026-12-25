import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { busyWait } from '@gyblos/buyer/busy-wait';
import {
  BUYER_SELECTION_CODES,
  SELLER_FAILURE_PHASES,
} from '@gyblos/buyer/constants';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { busyRefusals, listingRenewal } from '@gyblos/buyer/listing-renewal';
import { affordableRouteSelect } from '@gyblos/buyer/quote-selection';
import * as retiring from '@gyblos/buyer/session-retirement';
import { noCandidateLeft } from '@gyblos/buyer/session-routing';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import {
  InsufficientWalletBalanceError,
  UnsentSellerBusyError,
} from '@gyblos/node/buyer-paid-error';
import {
  createBuyerRouter,
  type BuyerRoutePorts,
} from '@gyblos/node/buyer-routing';
import { UnsentLongRequestError } from '@gyblos/node/buyer-session';
import { OVERBILLED_KINDS } from '@gyblos/node/constants';
import { CONTROL_CODES, REASONING_LEVELS } from '@gyblos/protocol/constants';
import { UnsentChannelLimitError } from '@gyblos/protocol/payment-session';

import { batchQuote } from './support/batch-quote';
import { none, POOL } from './support/session-retirement';

const both = (price: number) => ({
  inputAtomicPerMtok: String(price),
  outputAtomicPerMtok: String(price),
});
const MOST = 100;
const MONEY = 1_000_000_000_000n;
const SECOND = 1_000;

interface Market {
  sellers: Record<string, number>;
  open: string[];
  busyMs?: Record<string, number>;
  onBusy?: string;
  left?: Record<string, bigint>;
  tooLong?: string;
  funded?: string;
  busyQuestion?: string;
  pinnedNodeId?: string;
  chosen?: boolean;
  softPin?: boolean;
  state?: retiring.RetirementState;
  anySeller?: boolean;
}

async function ask(t: TestContext, market: Market) {
  const { sellers, open, pinnedNodeId, chosen, state = {} } = market;
  const { quote } = await batchQuote();
  const routing = parseBuyerRoutingPolicy({
    allowPinnedFallback: market.softPin === true,
    ...(market.onBusy && { onBusy: market.onBusy }),
  });
  const router = createBuyerRouter({
    policy: routing,
    pinnedNodeId,
    priceCeilings: both(MOST),
    unresolved: async () => false,
    reference: async (nodeId) => both(sellers[nodeId] ?? 0),
    noCandidates: noCandidateLeft,
  });
  t.after(() => router.close());
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const now = () => Date.now() - start;
  const busy = (id: string) => now() < (market.busyMs?.[id] ?? 0);
  const wait = busyWait(routing, {
    now: Date.now,
    pause: async (ms) => t.mock.timers.setTime(Date.now() + ms),
  });
  const renewal = listingRenewal(undefined, wait);
  const paid: string[] = [];
  let waitedMs = 0;
  let refusesOnce = market.busyQuestion;
  const shortWallet = () =>
    new InsufficientWalletBalanceError({
      required_atomic: '1000000',
      balance_atomic: '0',
      network: 'network',
      mint: 'mint',
      deposit_address: 'buyer',
    });
  const ports: BuyerRoutePorts<string> = {
    free: async ({ nodeId }) => nodeId,
    relist: renewal.turn,
    async select(excluded, _signal, route) {
      const { pinnedNodeId: pin, priceCeilings, waitingFor } = route;
      const heard = wait.watching(undefined);
      if (market.anySeller && pin !== waitingFor)
        throw new FreeSelectionFailure({
          ok: false,
          code: SELLER_SELECTION_CODES.PINNED_REJECTED,
        });
      const nodeId = Object.keys(sellers).find((id) => {
        if (excluded.has(id) || (pin ?? id) !== id) return false;
        if (sellers[id]! > Number(priceCeilings.outputAtomicPerMtok))
          return false;
        if (busy(id))
          heard.onSellerFailure({
            nodeId: id,
            phase: SELLER_FAILURE_PHASES.QUOTE,
            code: CONTROL_CODES.BUSY,
          });
        return !busy(id);
      });
      if (nodeId === undefined && pin !== undefined && busy(pin))
        throw new UnsentSellerBusyError(pin, true);
      if (nodeId === undefined)
        throw new FreeSelectionFailure({
          ok: false,
          code: BUYER_SELECTION_CODES.NO_OFFER,
        });
      const price = sellers[nodeId]!;
      const free = price === 0;
      const offer = {
        ...quote.offer,
        prices: both(price),
        reasoning: free ? REASONING_LEVELS.OFF : REASONING_LEVELS.HIGH,
        ...(free && { maxAtomic: '0' }),
      };
      return { nodeId, quote: { ...quote, offer } };
    },
    async paid({ nodeId }) {
      paid.push(nodeId);
      if (nodeId === refusesOnce) {
        refusesOnce = undefined;
        throw new UnsentSellerBusyError(nodeId);
      }
      if (nodeId === market.tooLong)
        throw new UnsentLongRequestError(nodeId, new Error('too long'));
      if (nodeId === market.funded) return nodeId;
      if (open.includes(nodeId)) {
        if ((market.left?.[nodeId] ?? MONEY) >= BigInt(quote.offer.maxAtomic))
          return nodeId;
        throw new UnsentChannelLimitError(nodeId);
      }
      throw shortWallet();
    },
  };
  const affordable = affordableRouteSelect(
    ports.select,
    {
      preflight: async ({ offer }) => {
        const funded = [...open, market.funded].some(
          (id) =>
            id !== undefined &&
            sellers[id] === Number(offer.prices.outputAtomicPerMtok),
        );
        if (!funded) throw shortWallet();
      },
    },
    undefined,
  );
  const long = retiring.refusals(
    state,
    {
      ...POOL,
      routing,
      pinnedNodeId,
      chosen,
      ...busyRefusals(renewal),
      openAtomic: async (nodeId) => String(market.left?.[nodeId] ?? MONEY),
    },
    async () => open,
    none,
  );
  const routed = long.route({
    ...ports,
    ...(market.anySeller && { select: affordable }),
    takeRefusal: long.takeRefusal,
    paid: (winner, ...rest) =>
      long.paid(winner.nodeId, () => ports.paid(winner, ...rest)),
  });
  const asked = router
    .execute(
      { ...routed, relist: long.relisting(ports.relist!) },
      AbortSignal.timeout(20_000),
    )
    .catch(long.fail((error) => error))
    .then(({ result }) => result)
    .finally(() => {
      waitedMs = now();
      t.mock.timers.reset();
    });
  return { asked, paid, waitedMs: () => waitedMs };
}

void test('a question uses the open channel of a dearer seller when the wallet cannot open one with the cheapest', async (t) => {
  for (const [anySeller, tried] of [
    [false, ['cheap', 'dear']],
    [true, ['dear']],
  ] as const) {
    const { asked, paid } = await ask(t, {
      sellers: { cheap: 1, dear: 5 },
      open: ['dear'],
      anySeller,
    });
    assert.equal(await asked, 'dear');
    assert.deepEqual(paid, tried);
  }
});

void test('of several open channels, the question uses the cheapest', async (t) => {
  for (const sellers of [
    { cheap: 1, dearest: 9, dear: 5 },
    { cheap: 5, dearest: 5, dear: 3 },
  ]) {
    const { asked } = await ask(t, { sellers, open: ['dearest', 'dear'] });
    assert.equal(await asked, 'dear');
  }
});

void test('a dearer open channel is used within the highest price of the person, also after a cheaper seller was busy', async (t) => {
  const { asked, paid } = await ask(t, {
    sellers: { first: 1, cheap: 1, dear: MOST },
    open: ['dear'],
    busyQuestion: 'first',
  });
  assert.equal(await asked, 'dear');
  assert.deepEqual(paid, ['first', 'cheap', 'dear']);
});

void test('an open channel never takes a question above the highest price of the person', async (t) => {
  const { asked, paid } = await ask(t, {
    sellers: { cheap: 1, dear: MOST + 1 },
    open: ['dear'],
  });
  await assert.rejects(asked, InsufficientWalletBalanceError);
  assert.deepEqual(paid, ['cheap']);
});

void test('a seller that the person fixed or chose is never changed for a dearer one', async (t) => {
  for (const fixed of [
    { pinnedNodeId: 'cheap' },
    { pinnedNodeId: 'cheap', softPin: true },
    { chosen: true },
  ]) {
    const { asked, paid } = await ask(t, {
      sellers: { cheap: 1, dear: 5 },
      open: ['dear'],
      ...fixed,
    });
    await assert.rejects(asked, InsufficientWalletBalanceError);
    assert.deepEqual(paid, ['cheap']);
  }
});

void test('the open channel of a paused seller, or of one that did not deliver, is never used for being open', async (t) => {
  const paused: retiring.RetirementState = {};
  retiring
    .overbilledPort(paused)
    .onOverbilled('dear', OVERBILLED_KINDS.IMPOSSIBLE);
  const undelivered: retiring.RetirementState = {};
  retiring.undeliveredPort(undelivered).onUndelivered('dear');
  for (const state of [paused, undelivered]) {
    const { asked, paid } = await ask(t, {
      sellers: { cheap: 1, dear: 5 },
      open: ['dear'],
      state,
    });
    await assert.rejects(asked, InsufficientWalletBalanceError);
    assert.ok(!paid.includes('dear'));
  }
});

void test('a question waits a moment for a busy open channel at the first price instead of paying a dearer one', async (t) => {
  const { asked } = await ask(t, {
    sellers: { cheap: 1, held: 1, dear: 5 },
    open: ['held', 'dear'],
    busyMs: { held: 3 * SECOND },
  });
  assert.equal(await asked, 'held');
});

void test('a question does not wait long for a cheaper open channel while a dearer one can answer', async (t) => {
  for (const [onBusy, most] of [
    ['reroute', 10 * SECOND],
    ['reject', 0],
  ] as const) {
    const { asked, waitedMs } = await ask(t, {
      sellers: { cheap: 1, held: 1, dear: 5 },
      open: ['held', 'dear'],
      busyMs: { held: Number.POSITIVE_INFINITY },
      onBusy,
    });
    assert.equal(await asked, 'dear');
    assert.ok(waitedMs() <= most, `${onBusy}: ${waitedMs()} ms`);
  }
});

void test('a question does not wait for a busy open channel that is dearer than one it can use now', async (t) => {
  const { asked } = await ask(t, {
    sellers: { cheap: 1, dearest: 9, dear: 5 },
    open: ['dearest', 'dear'],
    busyMs: { dearest: SECOND },
  });
  assert.equal(await asked, 'dear');
});

void test('a dearer open channel that is busy with another buyer takes the question at its turn', async (t) => {
  for (const anySeller of [false, true]) {
    const { asked } = await ask(t, {
      sellers: { cheap: 1, dear: 5 },
      open: ['dear'],
      busyMs: { dear: 40 * SECOND },
      anySeller,
    });
    assert.equal(await asked, 'dear');
  }
});

void test('with any seller and a dearer open channel that stays busy, the answer asks to fund the wallet', async (t) => {
  for (const onBusy of ['reroute', 'reject']) {
    const { asked, paid } = await ask(t, {
      sellers: { cheap: 1, dear: 5 },
      open: ['dear'],
      busyMs: { dear: Number.POSITIVE_INFINITY },
      anySeller: true,
      onBusy,
    });
    await assert.rejects(asked, InsufficientWalletBalanceError);
    assert.deepEqual(paid, []);
  }
});

void test('an open channel that cannot pay for the question does not hide a dearer one that can', async (t) => {
  for (const middle of [1, 3]) {
    const { asked } = await ask(t, {
      sellers: { cheap: 1, middle, dear: 5 },
      open: ['middle', 'dear'],
      left: { middle: 1n },
    });
    assert.equal(await asked, 'dear');
  }
});

void test('when no open channel can pay for the question, the answer still asks to fund the wallet', async (t) => {
  const { asked } = await ask(t, {
    sellers: { cheap: 1, dear: 5 },
    open: ['dear'],
    left: { dear: 1n },
  });
  await assert.rejects(asked, InsufficientWalletBalanceError);
});

void test('a dearer seller without an open channel never takes the question after an open one', async (t) => {
  for (const after of [
    { tooLong: 'dear' },
    { busyQuestion: 'dear', busyMs: { dear: 1 } },
  ]) {
    const { asked, paid } = await ask(t, {
      sellers: { cheap: 1, dear: 5, other: 4 },
      open: ['dear'],
      funded: 'other',
      ...after,
    });
    await asked.catch(() => undefined);
    assert.ok(!paid.includes('other'), JSON.stringify(paid));
  }
});

void test('a dearer open channel answers at the level that was asked before a free seller answers without it', async (t) => {
  const { asked } = await ask(t, {
    sellers: { cheap: 1, dear: 5, free: 0 },
    open: ['dear'],
  });
  assert.equal(await asked, 'dear');
});
