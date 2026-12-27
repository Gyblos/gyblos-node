import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { BUYER_SELECTION_CODES } from '@gyblos/buyer/constants';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import * as retiring from '@gyblos/buyer/session-retirement';
import { noCandidateLeft } from '@gyblos/buyer/session-routing';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { BUYER_BUSY_POLICIES } from '@gyblos/core/constants';
import {
  createBuyerRouter,
  UnsentSellerBusyError,
  type BuyerRoutePorts,
} from '@gyblos/node/buyer-routing';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchQuote } from './support/batch-quote';
import { none, POOL, prices } from './support/session-retirement';

const TEST_MS = 20_000;

interface Market {
  before: string[];
  after?: string[];
  busy?: boolean;
  pinned?: boolean;
  fallback?: boolean;
  dear?: string;
  closed?: boolean;
}

async function ask(t: TestContext, market: Market) {
  const { quote } = await batchQuote();
  const routing = parseBuyerRoutingPolicy({
    ...(market.busy && { onBusy: BUYER_BUSY_POLICIES.WAIT }),
    ...(market.fallback && { allowPinnedFallback: true }),
  });
  const pin = market.pinned ? { pinnedNodeId: 'A' } : {};
  const router = createBuyerRouter({
    ...pin,
    policy: routing,
    priceCeilings: prices,
    unresolved: async () => false,
    reference: async () => quote.offer.prices,
    noCandidates: noCandidateLeft,
  });
  t.after(() => router.close());
  let listed = market.before;
  let busy = market.busy === true;
  let waited = false;
  let closed = market.closed === true;
  const priced = (nodeId: string) =>
    nodeId === market.dear
      ? { ...quote, offer: { ...quote.offer, prices } }
      : quote;
  const paid: string[] = [];
  const ports: BuyerRoutePorts<string> = {
    free: async () => assert.fail('free route'),
    async select(excluded, _signal, { pinnedNodeId, priceCeilings }) {
      const nodeId = [...new Set(['A', ...listed])].find(
        (id) =>
          !excluded.has(id) &&
          (pinnedNodeId ?? id) === id &&
          BigInt(priced(id).offer.prices.inputAtomicPerMtok) <=
            BigInt(priceCeilings.inputAtomicPerMtok),
      );
      if (!nodeId)
        throw new FreeSelectionFailure({
          ok: false,
          code: BUYER_SELECTION_CODES.NO_OFFER,
        });
      const mark = listed.includes(nodeId) ? {} : { unlisted: true as const };
      return { nodeId, quote: priced(nodeId), ...mark };
    },
    async relist() {
      if (waited || !market.after) return false;
      waited = true;
      listed = market.after;
      return true;
    },
    async paid(winner) {
      paid.push(winner.nodeId);
      if (busy) {
        busy = false;
        throw new UnsentSellerBusyError(winner.nodeId, true);
      }
      if (closed) {
        closed = false;
        throw new retiring.RetiredSellerChannel(winner.nodeId);
      }
      if (!listed.includes(winner.nodeId))
        throw new UnsentSellerChoiceError(
          SESSION_CODES.REPLACEMENT_REQUIRED,
          winner.nodeId,
        );
      return winner.nodeId;
    },
  };
  const routed = retiring
    .refusals({}, { ...POOL, ...pin, routing }, async () => ['A'], none)
    .route(ports);
  const answer = router.execute(routed, AbortSignal.timeout(TEST_MS));
  return { answer: answer.then(({ result }) => result), paid };
}

const replacement = { code: SESSION_CODES.REPLACEMENT_REQUIRED };

void test('a question the channel of an unlisted seller cannot cover goes to a listed seller', async (t) => {
  const { answer, paid } = await ask(t, { before: ['B'] });
  assert.equal(await answer, 'B');
  assert.deepEqual(paid, ['A', 'B']);
});

void test('with nobody else listed, the buyer waits once for the list and pays whoever it shows', async (t) => {
  const other = await ask(t, { before: [], after: ['B'] });
  assert.equal(await other.answer, 'B');
  const same = await ask(t, { before: [], after: ['A'] });
  assert.equal(await same.answer, 'A');
  assert.deepEqual(same.paid, ['A', 'A']);
  assert.deepEqual(other.paid, ['A', 'B']);
  const nobody = await ask(t, { before: [], after: [] });
  await assert.rejects(nobody.answer, replacement);
  assert.deepEqual(nobody.paid, ['A']);
});

void test('a seller the question waited for because it was busy does not hold it when its channel is short', async (t) => {
  const { answer, paid } = await ask(t, { before: ['B'], busy: true });
  assert.equal(await answer, 'B');
  assert.deepEqual(paid, ['A', 'A', 'B']);
});

void test('a pin to an unlisted seller whose channel is short holds, unless the buyer allowed another', async (t) => {
  for (const busy of [false, true]) {
    const held = await ask(t, { before: ['B'], pinned: true, busy });
    await assert.rejects(held.answer, replacement);
    assert.ok(!held.paid.includes('B'));
  }
  const loose = await ask(t, { before: ['B'], pinned: true, fallback: true });
  assert.equal(await loose.answer, 'B');
});

void test('a dearer seller is asked only after the ones within the first price, and never instead of a pin', async (t) => {
  const cheaper = await ask(t, { before: ['B', 'C'], dear: 'B' });
  assert.equal(await cheaper.answer, 'C');
  const only = await ask(t, { before: ['B'], dear: 'B' });
  assert.equal(await only.answer, 'B');
  const later = await ask(t, { before: [], after: ['C', 'B'], dear: 'C' });
  assert.equal(await later.answer, 'B');
  const pin = { dear: 'B', pinned: true, fallback: true };
  const back = await ask(t, { before: ['B'], after: ['A', 'B'], ...pin });
  assert.equal(await back.answer, 'A');
  const held = await ask(t, { before: ['B'], ...pin });
  await assert.rejects(held.answer, replacement);
});

void test('a hidden seller whose channel was already closed waits for the list too', async (t) => {
  const same = await ask(t, { before: [], after: ['A'], closed: true });
  assert.equal(await same.answer, 'A');
  const other = await ask(t, { before: ['B'], closed: true });
  assert.equal(await other.answer, 'B');
  const nobody = await ask(t, { before: [], after: [], closed: true });
  await assert.rejects(nobody.answer, replacement);
});
