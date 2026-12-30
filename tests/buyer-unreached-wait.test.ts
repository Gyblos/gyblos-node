import assert from 'node:assert/strict';
import { syncBuiltinESMExports } from 'node:module';
import { test, type TestContext } from 'node:test';

import { busyWait } from '@gyblos/buyer/busy-wait';
import { BUYER_SELECTION_CODES } from '@gyblos/buyer/constants';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { listingRenewal } from '@gyblos/buyer/listing-renewal';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { noCandidateLeft } from '@gyblos/buyer/session-routing';
import { BUYER_ROUTING_DEFAULTS } from '@gyblos/config/buyer-routing';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { BUYER_BUSY_POLICIES } from '@gyblos/core/constants';
import {
  createBuyerRouter,
  UnsentSellerBusyError,
} from '@gyblos/node/buyer-routing';
import { BUYER_PAID_TIMEOUTS } from '@gyblos/node/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { batchQuote } from './support/batch-quote';
import { prices } from './support/session-retirement';

const TICK_MS = 50;
const SELLER = 'seller-a';
const BUSY_SELLER = 'seller-b';

async function simulatedWait(
  t: TestContext,
  policy: unknown,
  pinned: boolean,
  connectMs: number,
  busyMs?: number,
) {
  const { quote } = await batchQuote();
  t.mock.timers.enable({
    apis: ['setTimeout', 'setInterval', 'Date'],
    now: Date.now(),
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.timers.reset();
    syncBuiltinESMExports();
  });
  const routing = parseBuyerRoutingPolicy(policy);
  const renewal = listingRenewal(
    undefined,
    busyWait(routing, { now: Date.now }),
  );
  const router = createBuyerRouter({
    policy: routing,
    priceCeilings: prices,
    pinnedNodeId: pinned ? SELLER : undefined,
    unresolved: async () => false,
    reference: async () => quote.offer.prices,
    noCandidates: noCandidateLeft,
  });
  const began = Date.now();
  const seen = { tries: 0, busy: 0, ms: 0 };
  let error: unknown;
  let answeredBy: string | undefined;
  const sellers = busyMs ? [BUSY_SELLER, SELLER] : [SELLER];
  const ended = router
    .execute(
      {
        free: async () => assert.fail('priced quotes only'),
        relist: (failure, signal) =>
          renewal.turn(failure, signal, {
            sellerBusy: (busy) => void (seen.busy += Number(busy)),
          }),
        sellerBusy: (busy) => void (seen.busy += Number(busy)),
        async select(excluded) {
          const nodeId = sellers.find((id) => !excluded.has(id));
          if (nodeId) return { nodeId, quote };
          throw new FreeSelectionFailure({
            ok: false,
            code: BUYER_SELECTION_CODES.NO_OFFER,
          });
        },
        async paid({ nodeId }, signal) {
          seen.tries++;
          await new Promise<void>((resolve) => setTimeout(resolve, connectMs));
          signal.throwIfAborted();
          if (nodeId === SELLER)
            throw new UnsentSellerBusyError(SELLER, true, true);
          if (Date.now() - began < busyMs!)
            throw new UnsentSellerBusyError(nodeId, true);
          return nodeId;
        },
      },
      new AbortController().signal,
    )
    .then(
      ({ result }) => {
        answeredBy = result as string;
      },
      (failure: unknown) => {
        error = failure;
        seen.ms = Date.now() - began;
      },
    );
  while (
    !error &&
    !answeredBy &&
    Date.now() - began < 2 * BUYER_PAID_TIMEOUTS.requestMs
  ) {
    for (let turns = 0; turns < 4; turns++)
      await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(TICK_MS);
  }
  await ended;
  return { view: classifyPaidError(error), answeredBy, ...seen };
}

const WAIT = { onBusy: BUYER_BUSY_POLICIES.WAIT };
for (const pinned of [false, true])
  for (const [name, policy, connectMs, limitMs] of [
    ['by default', undefined, 50, BUYER_PAID_TIMEOUTS.requestMs],
    [
      'by default, with slow attempts',
      undefined,
      10_000,
      BUYER_PAID_TIMEOUTS.requestMs,
    ],
    ['for 30 seconds', WAIT, 50, 30_000],
  ] as const)
    void test(`a buyer that waits ${name} for a${pinned ? ' chosen' : ''} seller it cannot connect to says at the end that it was not reached, and never that it is busy`, async (t) => {
      const end = await simulatedWait(t, policy, pinned, connectMs);
      assert.deepEqual(
        [end.view?.code, end.view?.neverSent],
        [PAID_EXECUTION_CODES.PEER, true],
      );
      assert.ok(end.tries > 10, `${end.tries} attempts`);
      assert.ok(end.ms < limitMs, `ended after ${end.ms} ms`);
      assert.ok(end.ms > 0.85 * limitMs, `ended after ${end.ms} ms`);
      assert.equal(end.busy, 0);
    });

const LAST_ASK_MS =
  BUYER_PAID_TIMEOUTS.requestMs - BUYER_ROUTING_DEFAULTS.queueReserveMs;
for (const [when, busyMs, answeredBy] of [
  ['before', LAST_ASK_MS - 5_000, BUSY_SELLER],
  ['only in', LAST_ASK_MS + 5_000, undefined],
] as const)
  void test(`a busy seller that is free ${when} the last 20 seconds of the time limit ${answeredBy ? 'answers' : 'is not asked again'}, although another one cannot be reached`, async (t) => {
    const end = await simulatedWait(t, undefined, false, 50, busyMs);
    assert.equal(end.answeredBy, answeredBy);
    assert.equal(end.busy > 0, true);
    if (answeredBy) return;
    assert.equal(end.view?.neverSent, true);
    assert.ok(end.ms > 0.85 * BUYER_PAID_TIMEOUTS.requestMs);
    assert.ok(end.ms <= LAST_ASK_MS, `ended after ${end.ms} ms`);
  });
