import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { busyWait } from '@gyblos/buyer/busy-wait';
import { BUYER_SELECTION_CODES } from '@gyblos/buyer/constants';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { listingRenewal } from '@gyblos/buyer/listing-renewal';
import * as retiring from '@gyblos/buyer/session-retirement';
import { noCandidateLeft } from '@gyblos/buyer/session-routing';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import {
  createBuyerRouter,
  UnsentSellerBusyError,
  type BuyerRoutePorts,
} from '@gyblos/node/buyer-routing';

import { batchQuote } from './support/batch-quote';
import { none, prices } from './support/session-retirement';

const OTHER_FREE_MS = 5_000;
const SOON_MS = 15_000;

interface Market {
  refusals: number;
  otherRefusals?: number;
  freeAgainMs?: number;
  pinned?: boolean;
  allowPinnedFallback?: boolean;
}

async function twoSellers(t: TestContext, market: Market) {
  const { quote } = await batchQuote();
  const policy = parseBuyerRoutingPolicy({
    allowPinnedFallback: market.allowPinnedFallback === true,
  });
  let paused = 0;
  const began = performance.now();
  const clock = () => paused + performance.now() - began;
  const renewal = listingRenewal(
    1,
    busyWait(policy, {
      now: clock,
      pause: async (ms, signal) => {
        paused += ms;
        await new Promise((resolve) => setImmediate(resolve));
        signal.throwIfAborted();
      },
    }),
  );
  const router = createBuyerRouter({
    policy,
    priceCeilings: prices,
    ...(market.pinned && { pinnedNodeId: 'A' }),
    unresolved: async () => false,
    reference: async () => quote.offer.prices,
    noCandidates: noCandidateLeft,
  });
  t.after(() => router.close());
  const asked: string[] = [];
  const ceilings = new Set<string>();
  const refused = { A: 0, B: 0 };
  const refusals = { A: market.refusals, B: market.otherRefusals ?? 0 };
  const freeAt = (id: string) => {
    if (id === 'B') return OTHER_FREE_MS;
    return refused.A < market.refusals ? 0 : (market.freeAgainMs ?? Infinity);
  };
  const ports: BuyerRoutePorts<string> = {
    free: async () => assert.fail('free route'),
    relist: renewal.turn,
    async select(excluded, _signal, { pinnedNodeId, priceCeilings }) {
      const open = (pinnedNodeId ? [pinnedNodeId] : ['A', 'B']).filter(
        (id) => !excluded.has(id),
      );
      asked.push(open.join('+'));
      if (open.includes('B')) ceilings.add(JSON.stringify(priceCeilings));
      const nodeId = open.find((id) => clock() >= freeAt(id));
      if (nodeId) return { nodeId, quote };
      if (pinnedNodeId) throw new UnsentSellerBusyError(pinnedNodeId, true);
      for (const id of open) renewal.wait.mark(id);
      throw new FreeSelectionFailure({
        ok: false,
        code: BUYER_SELECTION_CODES.NO_OFFER,
      });
    },
    async paid({ nodeId }) {
      const id = nodeId === 'B' ? 'B' : 'A';
      if (refused[id]++ < refusals[id])
        throw new UnsentSellerBusyError(id, true);
      return `answered by ${id}`;
    },
  };
  const routed = retiring
    .refusals({}, { session: {} }, async () => ['A'], none)
    .route(ports);
  Object.assign(routed, { relist: ports.relist });
  const outcome = await router
    .execute(routed, AbortSignal.timeout(60_000))
    .then(
      ({ result }) => result,
      (error: { code?: string }) => String(error.code ?? error),
    );
  return { outcome, ms: clock(), asked, ceilings };
}

void test('a question refused once moves to another seller as soon as it has a place', async (t) => {
  const { outcome, ms } = await twoSellers(t, { refusals: 1 });
  assert.equal(outcome, 'answered by B');
  assert.ok(ms < SOON_MS, `answered at ${Math.round(ms)} ms`);
});

void test('a seller the buyer pinned with others allowed does not hold the question', async (t) => {
  for (const refusals of [0, 1]) {
    const market = { refusals, pinned: true, allowPinnedFallback: true };
    const { outcome, ms } = await twoSellers(t, market);
    assert.equal(outcome, 'answered by B');
    assert.ok(ms < SOON_MS, `answered at ${Math.round(ms)} ms`);
  }
});

void test('a seller chosen by the person is the only one asked', async (t) => {
  const market = { refusals: 1, pinned: true, freeAgainMs: 20_000 };
  const { outcome, asked } = await twoSellers(t, market);
  assert.equal(outcome, 'answered by A');
  assert.deepEqual([...new Set(asked)], ['A']);
});

void test('two sellers that refuse in turn are both asked again', async (t) => {
  const { outcome, ms } = await twoSellers(t, {
    refusals: 1,
    otherRefusals: 3,
    freeAgainMs: 30_000,
  });
  assert.ok(ms < 45_000, `answered at ${Math.round(ms)} ms`);
  assert.match(outcome, /^answered by [AB]$/);
});

void test('waiting never raises what another seller may charge', async (t) => {
  const { quote } = await batchQuote();
  const { ceilings } = await twoSellers(t, { refusals: 1 });
  const [first, ...rest] = [...ceilings];
  assert.equal(first, JSON.stringify(prices));
  assert.deepEqual(rest, [JSON.stringify(quote.offer.prices)]);
});
