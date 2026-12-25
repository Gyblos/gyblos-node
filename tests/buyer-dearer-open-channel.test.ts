import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { BUYER_SELECTION_CODES } from '@gyblos/buyer/constants';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import * as retiring from '@gyblos/buyer/session-retirement';
import { noCandidateLeft } from '@gyblos/buyer/session-routing';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import {
  InsufficientWalletBalanceError,
  UnsentSellerBusyError,
} from '@gyblos/node/buyer-paid-error';
import {
  createBuyerRouter,
  type BuyerRoutePorts,
} from '@gyblos/node/buyer-routing';
import { OVERBILLED_KINDS } from '@gyblos/node/constants';
import { REASONING_LEVELS } from '@gyblos/protocol/constants';

import { batchQuote } from './support/batch-quote';
import { none, POOL } from './support/session-retirement';

const both = (price: number) => ({
  inputAtomicPerMtok: String(price),
  outputAtomicPerMtok: String(price),
});
const MOST = 100;

interface Market {
  sellers: Record<string, number>;
  open: string[];
  busy?: Record<string, number>;
  busyQuestion?: string;
  pinnedNodeId?: string;
  chosen?: boolean;
  softPin?: boolean;
  state?: retiring.RetirementState;
}

async function ask(t: TestContext, market: Market) {
  const { sellers, open, pinnedNodeId, chosen, state = {} } = market;
  const { quote } = await batchQuote();
  const routing = parseBuyerRoutingPolicy({
    allowPinnedFallback: market.softPin === true,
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
  const busy = new Map(Object.entries(market.busy ?? {}));
  const seen = new Set<string>();
  const paid: string[] = [];
  let busyNow = new Set<string>();
  let waits = 0;
  let refusesOnce = market.busyQuestion;
  const ports: BuyerRoutePorts<string> = {
    free: async ({ nodeId }) => nodeId,
    async relist() {
      waits++;
      const waiting = [...busy].filter(([, turns]) => turns > 0);
      for (const [nodeId, turns] of waiting) busy.set(nodeId, turns - 1);
      return waiting.length > 0;
    },
    async select(excluded, _signal, { pinnedNodeId: pin, priceCeilings }) {
      busyNow = new Set();
      const nodeId = Object.keys(sellers).find((id) => {
        if (excluded.has(id) || (pin ?? id) !== id) return false;
        if (sellers[id]! > Number(priceCeilings.outputAtomicPerMtok))
          return false;
        if (!busy.has(id) || busy.get(id) === 0) return true;
        seen.add(id);
        busyNow.add(id);
        return false;
      });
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
      if (open.includes(nodeId)) return nodeId;
      throw new InsufficientWalletBalanceError({
        required_atomic: '1000000',
        balance_atomic: '0',
        network: 'network',
        mint: 'mint',
        deposit_address: 'buyer',
      });
    },
  };
  const long = retiring.refusals(
    state,
    {
      ...POOL,
      routing,
      pinnedNodeId,
      chosen,
      sawBusy: (nodeId) => seen.has(nodeId),
      isBusy: (nodeId) => busyNow.has(nodeId),
    },
    async () => open,
    none,
  );
  const asked = router
    .execute(
      { ...long.route(ports), relist: long.relisting(ports.relist!) },
      AbortSignal.timeout(20_000),
    )
    .then(({ result }) => result);
  return { asked, paid, waits: () => waits };
}

void test('a question uses the open channel of a dearer seller when the wallet cannot open one with the cheapest', async (t) => {
  const { asked, paid } = await ask(t, {
    sellers: { cheap: 1, dear: 5 },
    open: ['dear'],
  });
  assert.equal(await asked, 'dear');
  assert.deepEqual(paid, ['cheap', 'dear']);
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

void test('a question waits for a busy open channel at the first price instead of paying a dearer one', async (t) => {
  const { asked } = await ask(t, {
    sellers: { cheap: 1, held: 1, dear: 5 },
    open: ['held', 'dear'],
    busy: { held: 2 },
  });
  assert.equal(await asked, 'held');
});

void test('a question does not wait for a busy open channel that is dearer than one it can use now', async (t) => {
  const { asked, waits } = await ask(t, {
    sellers: { cheap: 1, dearest: 9, dear: 5 },
    open: ['dearest', 'dear'],
    busy: { dearest: 2 },
  });
  assert.equal(await asked, 'dear');
  assert.equal(waits(), 0);
});

void test('a question that waited in vain for a cheaper open channel uses the dearer one', async (t) => {
  const { asked } = await ask(t, {
    sellers: { cheap: 1, held: 1, dear: 5 },
    open: ['held', 'dear'],
    busy: { held: 0.5 },
  });
  assert.equal(await asked, 'dear');
});

void test('a dearer open channel that is busy takes the question at its turn', async (t) => {
  const { asked } = await ask(t, {
    sellers: { cheap: 1, dear: 5 },
    open: ['dear'],
    busy: { dear: 2 },
  });
  assert.equal(await asked, 'dear');
});

void test('a dearer open channel answers at the level that was asked before a free seller answers without it', async (t) => {
  const { asked } = await ask(t, {
    sellers: { cheap: 1, dear: 5, free: 0 },
    open: ['dear'],
  });
  assert.equal(await asked, 'dear');
});
