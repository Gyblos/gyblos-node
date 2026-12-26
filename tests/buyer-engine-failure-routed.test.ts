import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';

import { busyWait } from '@gyblos/buyer/busy-wait';
import { listingRenewal } from '@gyblos/buyer/listing-renewal';
import type { ChatRequestDispatch } from '@gyblos/buyer/model-routes';
import { stopAnswers, stoppableRests } from '@gyblos/buyer/paid-stop';
import type { SessionState } from '@gyblos/buyer/session-manager';
import {
  DeclinedEngineFailure,
  ExpiredFundedQuoteError,
} from '@gyblos/node/batch-buyer';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import {
  portsFor,
  routeSetup,
  type RoutedPorts,
} from './support/requote-routed';

async function failingRoute(
  t: test.TestContext,
  { waits = true, stopsAt }: { waits?: boolean; stopsAt?: number } = {},
) {
  const setup = await routeSetup(t);
  const { first, nodeId } = setup;
  const pauses: number[] = [];
  const left: string[] = [];
  const stops: boolean[] = [];
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const renewal = listingRenewal(
    1,
    busyWait(undefined, {
      pause: async (ms, signal) => {
        pauses.push(ms);
        if (pauses.length === stopsAt) stops.push(stopAnswers(state)());
        signal.throwIfAborted();
      },
    }),
    { rest: (nodeIds) => left.push(...nodeIds) },
  );
  const executed: string[] = [];
  const routes: { pinnedNodeId?: string }[] = [];
  const manager: RoutedPorts['manager'] = {
    preflight: async () => {},
    checkChannel: async () => {},
    execute: async (quote): Promise<never> => {
      executed.push(quote.offer.requestId);
      throw new DeclinedEngineFailure(nodeId);
    },
    unresolved: async () => false,
    pinned: async () => ({ blocker: null, channelRemainingAtomic: null }),
    retired: async () => ({ blocker: null, channelRemainingAtomic: null }),
  };
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const ports = portsFor(
    setup,
    manager,
    { selection: setup.request.selection, maxTokens: 10, dispatch },
    state,
    routes,
    waits ? { renewal } : {},
  );
  await assert.rejects(
    ports.paid(
      { nodeId, quote: first },
      new AbortController().signal,
      () => {},
    ),
    { code: PAID_EXECUTION_CODES.ENGINE },
  );
  return {
    setup,
    pauses,
    left,
    executed,
    routes,
    nodeId,
    stops,
    stopsAgain: stopAnswers(state)(),
  };
}

void test('routePorts: a question that the engine of the seller fails is asked again to that seller only, with a new price each time', async (t) => {
  const { setup, pauses, left, executed, routes, nodeId } =
    await failingRoute(t);
  assert.deepEqual(pauses, [2_000, 5_000, 15_000]);
  assert.deepEqual(left, [nodeId, nodeId, nodeId]);
  assert.deepEqual(executed, [
    setup.first.offer.requestId,
    ...pauses.map(() => setup.second.offer.requestId),
  ]);
  assert.ok(routes.length === pauses.length);
  assert.ok(routes.every((route) => route.pinnedNodeId === nodeId));
});

void test('routePorts: a route that cannot wait ends with the error of the engine at once', async (t) => {
  const { executed, routes } = await failingRoute(t, { waits: false });
  assert.equal(executed.length, 1);
  assert.equal(routes.length, 0);
});

void test('routePorts: stopping the question during a pause ends it at once with the proof that nothing was charged', async (t) => {
  const { stops, pauses, executed, stopsAgain } = await failingRoute(t, {
    stopsAt: 2,
  });
  assert.deepEqual(stops, [true]);
  assert.deepEqual(pauses, [2_000, 5_000]);
  assert.equal(executed.length, 2);
  assert.equal(stopsAgain, false);
});

void test('stopping while a try waits for a price ends the wait and asks no more', async () => {
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const { signal } = new AbortController();
  let rested = 0;
  const { rest, priced } = stoppableRests(
    state,
    signal,
    async (_id, halted) => {
      rested++;
      return halted;
    },
  );
  const limit = await rest('seller-a', false);
  assert.ok(limit);
  const quote = priced(once(limit, 'abort').then(() => 'late quote'));
  assert.equal(stopAnswers(state)(), true);
  await assert.rejects(quote, ExpiredFundedQuoteError);
  assert.equal(await rest('seller-a', true), undefined);
  assert.equal(rested, 1);
  assert.equal(stopAnswers(state)(), false);
  assert.equal(signal.aborted, false);
});

void test('a question that goes on after its pause is stopped by its own answer', async () => {
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const { signal } = new AbortController();
  const { rest, priced } = stoppableRests(state, signal, async () => signal);
  await rest('seller-a', false);
  assert.equal(await priced(Promise.resolve('quote')), 'quote');
  assert.equal(stopAnswers(state)(), false);
});

void test('cancelling the question during a pause ends it as cancelled', async () => {
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const caller = new AbortController();
  const left = new Error('left');
  const { rest } = stoppableRests(state, caller.signal, async (_id, signal) => {
    caller.abort(left);
    signal.throwIfAborted();
    return signal;
  });
  await assert.rejects(rest('seller-a', false), left);
  assert.equal(stopAnswers(state)(), false);
});

void test('the question knows how to end its own pause only while it lasts', async () => {
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const dispatch: ChatRequestDispatch = { paid: true, dispatched: true };
  const { signal } = new AbortController();
  const { rest, priced } = stoppableRests(
    state,
    signal,
    async (_id, halted) => {
      dispatch.endRest?.();
      halted.throwIfAborted();
      return halted;
    },
    dispatch,
  );
  assert.equal(await rest('seller-a', false), undefined);
  assert.equal(dispatch.endRest, undefined);
  const going = stoppableRests(state, signal, async () => signal, dispatch);
  await going.rest('seller-a', false);
  assert.ok(dispatch.endRest);
  await going.priced(Promise.resolve('quote'));
  assert.equal(dispatch.endRest, undefined);
});
