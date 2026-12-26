import assert from 'node:assert/strict';
import test from 'node:test';

import { busyWait } from '@gyblos/buyer/busy-wait';
import { listingRenewal } from '@gyblos/buyer/listing-renewal';
import type { ChatRequestDispatch } from '@gyblos/buyer/model-routes';
import type { SessionState } from '@gyblos/buyer/session-manager';
import { DeclinedEngineFailure } from '@gyblos/node/batch-buyer';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import {
  portsFor,
  routeSetup,
  type RoutedPorts,
} from './support/requote-routed';

async function failingRoute(t: test.TestContext, waits = true) {
  const setup = await routeSetup(t);
  const { first, nodeId } = setup;
  const pauses: number[] = [];
  const left: string[] = [];
  const renewal = listingRenewal(
    1,
    busyWait(undefined, {
      pause: async (ms) => void pauses.push(ms),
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
  const state: SessionState = { selections: new Map(), sending: new Map() };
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
  return { setup, pauses, left, executed, routes, nodeId };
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
  const { executed, routes } = await failingRoute(t, false);
  assert.equal(executed.length, 1);
  assert.equal(routes.length, 0);
});
