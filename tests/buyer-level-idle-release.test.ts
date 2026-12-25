import assert from 'node:assert/strict';
import test from 'node:test';

import * as retiring from '@gyblos/buyer/session-retirement';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';
import { OVERBILLED_KINDS } from '@gyblos/node/constants';
import { REASONING_LEVELS } from '@gyblos/protocol/constants';

import { batchQuote } from './support/batch-quote';
import { FREE, REFUSALS } from './support/free-fallback';
import { none, prices } from './support/session-retirement';

async function ask(free: boolean) {
  const { quote } = await batchQuote();
  const state: retiring.RetirementState = {};
  retiring.overbilledPort(state).onOverbilled('C', OVERBILLED_KINDS.IMPOSSIBLE);
  const pool = retiring.channels(state, async () => undefined);
  const [, [, shortWallet]] = REFUSALS;
  const ports: BuyerRoutePorts<string> = {
    free: async ({ nodeId }) => nodeId,
    async select(excluded, _signal, { pinnedNodeId, priceCeilings }) {
      const unpaid = priceCeilings.outputAtomicPerMtok === '0';
      const nodeId = unpaid ? 'F' : 'A';
      if (excluded.has(nodeId) || (unpaid && !free))
        throw new Error('No seller');
      if (pinnedNodeId && pinnedNodeId !== nodeId) throw new Error('No seller');
      const terms = unpaid
        ? { prices: FREE, maxAtomic: '0', reasoning: REASONING_LEVELS.OFF }
        : { reasoning: REASONING_LEVELS.HIGH };
      return {
        nodeId,
        quote: { ...quote, offer: { ...quote.offer, ...terms } },
      };
    },
    async paid({ nodeId, quote: { offer } }) {
      const only = pool.idleSellers(offer.requestId);
      if (only && !only.has('C')) throw shortWallet();
      return nodeId;
    },
  };
  const routing = parseBuyerRoutingPolicy(undefined);
  const routed = retiring
    .refusals(state, { session: {}, routing }, async () => ['C', 'D'], none)
    .route(ports);
  const { signal } = new AbortController();
  const route = { priceCeilings: prices };
  const first = await routed.select(new Set(), signal, route);
  const paid = await routed.paid(first, signal);
  if (paid) return paid;
  return (await routed.select(new Set(['A']), signal, route)).nodeId;
}

void test('a free seller answers a question with a level before the deposit of a stopped seller is freed', async () => {
  assert.equal(await ask(true), 'F');
  assert.equal(await ask(false), 'A');
});
