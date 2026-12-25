import assert from 'node:assert/strict';
import test from 'node:test';

import * as retiring from '@gyblos/buyer/session-retirement';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';
import { REASONING_LEVELS } from '@gyblos/protocol/constants';
import { UnsentChannelLimitError } from '@gyblos/protocol/payment-session';

import { batchQuote } from './support/batch-quote';
import { none, POOL, prices } from './support/session-retirement';

type Route = Parameters<BuyerRoutePorts<string>['select']>[2];

async function preferring(preferred: string, refusal: Error) {
  const { quote } = await batchQuote();
  const offer = { ...quote.offer, reasoning: REASONING_LEVELS.HIGH };
  const routes: Route[] = [];
  const routing = {
    ...parseBuyerRoutingPolicy(undefined),
    allowPinnedFallback: true,
  };
  const ports: BuyerRoutePorts<string> = {
    free: async ({ nodeId }) => nodeId,
    async select(excluded, _signal, route) {
      routes.push(route);
      const open = [route.pinnedNodeId, 'A', 'F'].filter(
        (id) => id !== undefined && !excluded.has(id),
      );
      return { nodeId: open[0]!, quote: { ...quote, offer } };
    },
    paid: async () => {
      throw refusal;
    },
  };
  const routed = retiring
    .refusals(
      {},
      { ...POOL, routing, pinnedNodeId: preferred },
      async () => [],
      none,
    )
    .route(ports);
  return { routed, routes };
}

void test('a question for a seller the user chose never moves to a free seller', async () => {
  const refusal = new UnsentChannelLimitError('A');
  const { routed, routes } = await preferring('P', refusal);
  const { signal } = new AbortController();
  const route = { pinnedNodeId: 'A', priceCeilings: prices };
  const winner = await routed.select(new Set(), signal, route);
  await assert.rejects(
    routed.paid(winner, signal),
    (error) => error === refusal,
  );
  assert.equal(routes.length, 1);
});

void test('a preferred seller that already failed does not hold back the free seller', async () => {
  const refusal = new UnsentChannelLimitError('A');
  const { routed, routes } = await preferring('P', refusal);
  const { signal } = new AbortController();
  const route = { pinnedNodeId: 'P', priceCeilings: prices };
  await routed.select(new Set(), signal, route);
  const winner = await routed.select(new Set(['P']), signal, route);
  assert.equal(winner.nodeId, 'A');
  assert.equal(await routed.paid(winner, signal), undefined);
  const free = routes.at(-1);
  assert.ok(free && 'pinnedNodeId' in free);
  assert.equal(free.pinnedNodeId, undefined);
  assert.equal(free.priceCeilings.outputAtomicPerMtok, '0');
});
